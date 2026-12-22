//! Relative offsets inside a single deletion. Preview only mutates a private sequence.
use super::{
    error::{Error, Result},
    restore_alignment::source_units,
    store::{Store, check_revision},
};
use crate::{
    timeline,
    wave::{self, Range},
};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeletedWindow {
    delete_id: String,
    window: Option<Range>,
    selection: Option<Range>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeletedAudition {
    delete_ids: Option<Vec<String>>,
    selection: Option<Range>,
    delete_id: String,
    range: Range,
    #[serde(default)]
    context: bool,
    context_range: Option<Range>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletedView {
    window: Range,
    selected: Option<Range>,
    detail: Vec<f32>,
    words: Vec<timeline::DeletedUnit>,
}
fn invalid() -> Error {
    Error::new(
        "DELETE_RESTORE_CONFLICT",
        "请选择单段删除痕迹内的有效原音范围。",
    )
}

pub(super) fn audio_span(clip: &timeline::Clip, offset: Range) -> Result<Range> {
    if offset.start >= offset.end
        || offset.end
            > clip
                .source_end_frame
                .saturating_sub(clip.source_start_frame)
    {
        return Err(invalid());
    }
    Ok(Range {
        start: clip.source_start_frame + offset.start,
        end: clip.source_start_frame + offset.end,
    })
}

impl Store {
    pub(super) fn deleted_units(
        read: &rusqlite::Connection,
        seq: &timeline::Sequence,
        id: &str,
        clip: &timeline::Clip,
        asset: &crate::media::Asset,
        stream: usize,
    ) -> Result<Vec<timeline::DeletedUnit>> {
        let saved = seq.saved_units(id);
        let logical = seq
            .deletion_text_source(id)
            .map(|(_, _, span)| span)
            .unwrap_or(Range {
                start: clip.source_start_frame,
                end: clip.source_end_frame,
            });
        let live = if asset.aligned_streams.contains(&stream) {
            let doc = Self::read_track_document(read, &asset.id, stream)?;
            source_units(&doc, asset.media.start_us.unwrap_or(0), logical)
        } else {
            vec![]
        };

        let units = if !saved.is_empty()
            && (live.len() < saved.len()
                || !live
                    .iter()
                    .flat_map(|u| u.2.chars())
                    .eq(saved.iter().flat_map(|u| u.2.chars())))
        {
            saved.to_vec()
        } else {
            live
        };
        Ok(units)
    }

    pub fn deleted_audio(&self, revision: u64, input: DeletedWindow) -> Result<DeletedView> {
        let mut db = self.connect(false)?;
        let read = db.transaction()?;
        let snapshot = Self::read(&read)?.current.with_routes();
        check_revision(&snapshot, revision)?;
        let seq = snapshot.draft.project_sequence(&snapshot.assets)?;
        let id = &input.delete_id;
        let clip = seq.deletion_audio_source(id).ok_or_else(invalid)?;
        let asset = timeline::find_asset(&snapshot.assets, &clip.source_id)?;
        let stream = clip
            .stream
            .or_else(|| snapshot.draft.primary_streams.get(&asset.id).copied())
            .unwrap_or(asset.media.primary_stream_index);
        let base = clip.source_start_frame;
        let total = clip.source_end_frame - base;
        let selected = input
            .selection
            .and_then(|selection| {
                Self::resolve_restore_portion(&read, &snapshot, &seq, id, selection).ok()
            })
            .map(|p| Range {
                start: p.source.start - base,
                end: p.source.end - base,
            });
        let units = Self::deleted_units(&read, &seq, id, clip, asset, stream)?;
        read.commit()?;
        let focus = selected
            .map(|s| s.start)
            .or_else(|| {
                let selection = input.selection?;
                let mut n = 0;
                units
                    .iter()
                    .find(|u| {
                        n += u.2.chars().count() as u64;
                        n > selection.start
                    })
                    .map(|u| u.0.saturating_sub(base))
            })
            .unwrap_or(0);
        let size = wave::RATE * 10;
        let start = focus
            .saturating_sub(wave::RATE * 2)
            .min(total.saturating_sub(size));
        let window = input.window.unwrap_or(Range {
            start,
            end: (start + size).min(total),
        });
        let span = audio_span(clip, window)?;
        if span.len() > size {
            return Err(invalid());
        }
        let words = units
            .iter()
            .filter(|u| {
                u.0 >= base && u.1 <= clip.source_end_frame && u.0 < span.end && u.1 > span.start
            })
            .map(|u| (u.0 - base, u.1 - base, u.2.clone()))
            .collect();
        let detail = match crate::pcm_cache::window_peaks(
            &crate::pcm_cache::directory(&self.0),
            asset,
            stream,
            span,
        ) {
            Ok(Some(levels)) => levels,
            _ => crate::pcm_cache::decode_window_peaks(asset, stream, span)?,
        };
        Ok(DeletedView {
            window,
            selected,
            detail,
            words,
        })
    }

    pub fn deleted_audition(
        &self,
        revision: u64,
        input: DeletedAudition,
        output: &Path,
    ) -> Result<u64> {
        let mut db = self.connect(false)?;
        let read = db.transaction()?;
        let snapshot = Self::read(&read)?.current.with_routes();
        check_revision(&snapshot, revision)?;
        let mut seq = snapshot
            .draft
            .project_sequence(&snapshot.assets)?
            .into_owned();
        let id = &input.delete_id;
        let at = seq.cut_join_frame(id).ok_or_else(invalid)?;
        if input.range.start >= input.range.end || input.range.len() > 20 * wave::RATE {
            return Err(invalid());
        }
        let (at, len) = if let Some(ids) = input.delete_ids {
            if !ids.contains(id) || input.context || input.context_range.is_some() {
                return Err(invalid());
            }
            let before = seq.frame_count();
            if ids.len() == 1 {
                let portion = input
                    .selection
                    .map(|r| Self::resolve_restore_portion(&read, &snapshot, &seq, id, r))
                    .transpose()?;
                seq.restore_delete(id, revision, portion)?;
            } else if let Some(selection) = input.selection {
                Self::restore_group_selection(
                    &read, &snapshot, &mut seq, &ids, selection, revision,
                )?;
            } else {
                seq.restore_delete_group(&ids, revision)?;
            }
            let total = seq.frame_count().checked_sub(before).ok_or_else(invalid)?;
            if input.range.start >= total {
                return Err(invalid());
            }
            (
                at + input.range.start,
                input.range.end.min(total) - input.range.start,
            )
        } else {
            if input.selection.is_some() {
                return Err(invalid());
            }
            let piece = seq.deletion_audio_source(id).ok_or_else(invalid)?;
            if let Some(full) = input.context_range {
                if !input.context || full.start > input.range.start || full.end < input.range.end {
                    return Err(invalid());
                }
                audio_span(piece, full)?;
            }
            let source = audio_span(piece, input.range)?;

            seq.restore_delete(
                id,
                revision,
                Some(timeline::RestorePortion {
                    source,
                    units: vec![],
                    left: String::new(),
                    right: String::new(),
                }),
            )?;

            (at, source.len())
        };
        read.commit()?;
        let context = if input.context { 2 * wave::RATE } else { 0 };
        // Interior pages share one boundary. Only the first and last page
        // can hear retained neighbors, never a repeat at each page break.
        let full = input.context_range.unwrap_or(input.range);
        let start = if input.range.start == full.start {
            at.saturating_sub(context)
        } else {
            at
        };
        let end = if input.range.end == full.end {
            (at + len + context).min(seq.frame_count())
        } else {
            at + len
        };
        let time = |f: u64| (f * 1_000_000 + wave::RATE / 2) / wave::RATE;
        let req = super::render::deletion_preview_request(revision, time(start), time(end))?;
        let plan = seq.plan(crate::pcm_cache::directory(&self.0), &snapshot, &req)?;
        wave::render_wav(&plan, output, true)
    }
}
