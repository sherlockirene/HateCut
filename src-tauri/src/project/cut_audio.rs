use super::{
    error::{Error, Result},
    model::Snapshot,
    speech_jobs::source_key,
    store::{Store, check_revision},
};
use crate::{timeline, wave};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;

const JOIN_CONTEXT: u64 = wave::RATE * 5;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum CutAudioTarget {
    Endpoint { delete_id: String, edge: CutEdge },
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CutEdge {
    Left,
    Right,
}

impl CutEdge {
    fn frame(self, range: wave::Range) -> u64 {
        match self {
            Self::Left => range.start,
            Self::Right => range.end,
        }
    }

    fn other(self) -> Self {
        match self {
            Self::Left => Self::Right,
            Self::Right => Self::Left,
        }
    }
}

#[derive(Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CutAudioPlan {
    target: CutAudioTarget,
    project_id: String,
    revision: u64,
    change: u64,
    asset_id: String,
    stream: usize,
    source: [u8; 32],
    window: wave::Range,
    display: wave::Range,
    shade: Option<wave::Range>,
    join: u64,
    original: wave::Range,
    adjustable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CutAudioView {
    #[serde(flatten)]
    plan: CutAudioPlan,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<Vec<f32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    waveform_span: Option<wave::Range>,
    #[serde(skip_serializing_if = "Option::is_none")]
    waveform_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    waveform_error_code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    boundary: Option<BoundaryContext>,
}

#[derive(Serialize)]
struct BoundaryContext {
    frame: u64,
    occurrence: String,
    words: Vec<BoundaryWord>,
}

#[derive(Serialize)]
struct BoundaryWord {
    text: String,
    start: u64,
    end: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum CutAudioAction {
    Adjust,
}

fn unavailable() -> Error {
    Error::new(
        "CUT_AUDIO_UNAVAILABLE",
        "这里没有一段可安全微调的连续原音。",
    )
}

fn stale() -> Error {
    Error::new("CUT_AUDIO_CHANGED", "剪口或原音已变更，请重新打开试听。")
}

fn cut_source_access(asset: &crate::media::Asset) -> Error {
    match asset.path.metadata().err().map(|error| error.kind()) {
        Some(std::io::ErrorKind::NotFound) => Error::new(
            "CUT_SOURCE_MISSING",
            "找不到剪口对应的原始录音。请重新连接素材盘，或把录音放回导入时的位置。",
        ),
        _ => Error::new(
            "CUT_SOURCE_ACCESS",
            "无法访问剪口对应的原始录音。请确认素材盘已连接，且 HateCut 有权限读取录音。",
        ),
    }
}

fn cut_waveform_error(asset: &crate::media::Asset, error: Error) -> Error {
    match error.code {
        "MEDIA_TOOL_MISSING" => Error::new(
            "CUT_WAVEFORM_TOOL_MISSING",
            "缺少媒体解码工具。请在「模型与组件」检查 FFmpeg。",
        ),
        "PCM_SOURCE_CHANGED" => Error::new(
            "CUT_SOURCE_CHANGED",
            "读取时原始录音发生变化。请重新打开这个剪口。",
        ),
        "PCM_WINDOW_INCOMPLETE" => Error::new(
            "CUT_WAVEFORM_INCOMPLETE",
            "这一端的音轨只返回了部分采样，无法准确显示波形。可先在主时间线定位剪口并确认这段能正常播放。",
        ),
        _ if asset.path.metadata().is_err() => cut_source_access(asset),
        _ => Error::new(
            "CUT_WAVEFORM_DECODE_FAILED",
            "媒体工具未能解码这一端的波形。请先在主时间线确认此轨能正常播放。",
        ),
    }
}

impl Store {
    pub fn cut_audio_plan(&self, revision: u64, target: CutAudioTarget) -> Result<CutAudioPlan> {
        let snapshot = self.snapshot()?.with_routes();
        check_revision(&snapshot, revision)?;
        let sequence = snapshot.draft.project_sequence(&snapshot.assets)?;
        Self::describe_cut_audio(
            &snapshot,
            &sequence,
            target,
            crate::agent::identity(&self.0)?,
        )
    }

    pub fn cut_audio_view(&self, revision: u64, target: CutAudioTarget) -> Result<CutAudioView> {
        let mut db = self.connect(false)?;
        let read = db.transaction()?;
        let snapshot = Self::read(&read)?.current.with_routes();
        check_revision(&snapshot, revision)?;
        let sequence = snapshot.draft.project_sequence(&snapshot.assets)?;
        let plan = Self::describe_cut_audio(
            &snapshot,
            &sequence,
            target,
            crate::agent::identity(&self.0)?,
        )?;
        let asset = timeline::find_asset(&snapshot.assets, &plan.asset_id)?;
        let boundary = Self::cut_boundary_context(&read, &sequence, asset, &plan);
        read.commit()?;
        let (detail, waveform_span, waveform_error) = {
            let window = plan.display;
            let cached = crate::pcm_cache::window_peaks(
                &crate::pcm_cache::directory(&self.0),
                asset,
                plan.stream,
                window,
            );
            let decode = |span| crate::pcm_cache::decode_window_peaks(asset, plan.stream, span);
            let result = match cached {
                Ok(Some(peaks)) => Ok(peaks),
                _ => decode(window),
            };
            match result {
                Ok(peaks) => (Some(peaks), None, None),
                Err(error) if error.code == "PCM_WINDOW_INCOMPLETE" => {
                    // Some containers/older assets only know the overall
                    // duration, not the selected track's earlier EOF.
                    // Retry once with a smaller, exact clock around the
                    // same edge. Keep the versioned editing plan intact.
                    let frame = boundary.as_ref().map_or(window.start, |edge| edge.frame);
                    let local = wave::Range {
                        start: frame.saturating_sub(wave::RATE).max(window.start),
                        end: frame.saturating_add(wave::RATE).min(window.end),
                    };
                    if local != window && local.intersect(plan.window).is_some() {
                        match decode(local) {
                            Ok(peaks) => (Some(peaks), Some(local), None),
                            Err(error) => (None, None, Some(cut_waveform_error(asset, error))),
                        }
                    } else {
                        (None, None, Some(cut_waveform_error(asset, error)))
                    }
                }
                Err(error) => (None, None, Some(cut_waveform_error(asset, error))),
            }
        };
        Ok(CutAudioView {
            plan,
            detail,
            waveform_span,
            waveform_error_code: waveform_error.as_ref().map(|error| error.code),
            waveform_error: waveform_error.map(|error| error.message),
            boundary,
        })
    }

    fn cut_boundary_context(
        db: &Connection,
        sequence: &timeline::Sequence,
        asset: &crate::media::Asset,
        plan: &CutAudioPlan,
    ) -> Option<BoundaryContext> {
        let CutAudioTarget::Endpoint { delete_id, edge } = &plan.target;
        let left = *edge == CutEdge::Left;
        let endpoint = sequence.cut_endpoint_source(delete_id, left)?;
        let clip = endpoint.audio.0;
        let frame = edge.frame(plan.original);
        let display = plan.display;
        let deleted = plan.shade.unwrap_or(plan.original).intersect(display);
        let kept = sequence
            .cut_kept_side(clip, plan.join, frame, left)
            .and_then(|span| span.intersect(display));
        let origin = asset.media.start_us.unwrap_or(0);
        let at = |time: i64| wave::to_frame(time.saturating_sub(origin).max(0) as u64);
        let mut words = Vec::new();
        if asset.aligned_streams.contains(&plan.stream)
            && let Ok(document) = Self::read_track_document(db, &plan.asset_id, plan.stream)
        {
            let first = document
                .words
                .partition_point(|word| at(word.end_us) <= display.start);
            let near = document.words[first..]
                .iter()
                .take_while(|word| at(word.start_us) < display.end);
            let timed = near
                .filter_map(|word| {
                    let time = wave::Range {
                        start: at(word.start_us),
                        end: at(word.end_us),
                    };
                    let side = if (left && time.end <= frame) || (!left && time.start >= frame) {
                        kept
                    } else {
                        deleted
                    };
                    // A cue overlapping the boundary without actual word times is not divided.
                    if (time.end <= frame || time.start >= frame)
                        && time.start < time.end
                        && side.is_some_and(|span| span.intersect(time) == Some(time))
                    {
                        Some(BoundaryWord {
                            text: word.text.clone(),
                            start: time.start,
                            end: time.end,
                        })
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>();
            let split = timed.partition_point(|word| word.end <= frame);
            words.extend(
                timed
                    .into_iter()
                    .skip(split.saturating_sub(6))
                    .take(split.min(6) + 6),
            );
        }
        Some(BoundaryContext {
            frame,
            occurrence: clip.id.clone(),
            words,
        })
    }

    fn describe_cut_audio(
        snapshot: &Snapshot,
        sequence: &timeline::Sequence,
        target: CutAudioTarget,
        project_id: String,
    ) -> Result<CutAudioPlan> {
        let CutAudioTarget::Endpoint { delete_id, edge } = &target;
        let endpoint = sequence
            .cut_endpoint_source(delete_id, *edge == CutEdge::Left)
            .ok_or_else(unavailable)?;
        let (clip, original, bounds, adjustable) = endpoint.audio;
        let asset = timeline::find_asset(&snapshot.assets, &clip.source_id)?;
        let stream = clip.stream.unwrap_or_else(|| {
            snapshot
                .draft
                .primary_streams
                .get(&asset.id)
                .copied()
                .unwrap_or(asset.media.primary_stream_index)
        });
        let track = asset.track(stream)?;
        let frame = edge.frame(original);
        let origin = asset.media.start_us.unwrap_or(0);
        let offset = track.start_us.unwrap_or(origin).saturating_sub(origin);
        let first = wave::to_frame(offset.max(0) as u64);
        let length = wave::source_frames(asset)?;
        let last = track
            .duration_us
            .map(|duration| wave::to_frame(offset.saturating_add(duration).max(0) as u64))
            .unwrap_or(length)
            .min(length);
        if frame < first || frame > last {
            return Err(unavailable());
        }
        let display = wave::Range {
            start: frame.saturating_sub(JOIN_CONTEXT).max(first),
            end: frame.saturating_add(JOIN_CONTEXT).min(last),
        };
        let join = sequence.cut_join_frame(delete_id).ok_or_else(unavailable)?;
        // The opposite edge and neighbouring deleted records never move.
        let body = if *edge == CutEdge::Left {
            wave::Range {
                start: bounds.start,
                end: original.end - 1,
            }
        } else {
            wave::Range {
                start: original.start + 1,
                end: bounds.end,
            }
        };
        let window = body.intersect(display).ok_or_else(unavailable)?;
        Ok(CutAudioPlan {
            target,
            project_id,
            revision: snapshot.revision,
            change: snapshot.change,
            asset_id: asset.id.clone(),
            stream,
            source: Sha256::digest(
                source_key(asset)
                    .map_err(|_| cut_source_access(asset))?
                    .as_bytes(),
            )
            .into(),
            window,
            display,
            shade: endpoint.shade,
            join,
            original,
            adjustable,
        })
    }

    /// Listen only to the retained side of this original endpoint in the draft.
    /// The far boundary is clipped to the nearest real retained clip, never
    /// crossing the splice, a different occurrence or another edit.
    pub fn cut_join_audition(
        &self,
        revision: u64,
        plan: CutAudioPlan,
        range: wave::Range,
        output: &Path,
    ) -> Result<u64> {
        let mut db = self.connect(false)?;
        let read = db.transaction()?;
        let snapshot = Self::read(&read)?.current.with_routes();
        check_revision(&snapshot, revision)?;
        let mut sequence = snapshot
            .draft
            .project_sequence(&snapshot.assets)?
            .into_owned();
        let CutAudioTarget::Endpoint {
            ref delete_id,
            edge,
        } = plan.target;
        let initial_join = plan.join;
        let left = edge == CutEdge::Left;
        let initial = edge.frame(plan.original);
        let current = edge.frame(range);
        let kept = sequence
            .cut_endpoint_source(delete_id, left)
            .and_then(|endpoint| {
                sequence.cut_kept_side(endpoint.audio.0, initial_join, initial, left)
            });
        let length = if left {
            current.saturating_sub(kept.map_or(initial, |span| span.start))
        } else {
            kept.map_or(initial, |span| span.end)
                .saturating_sub(current)
        }
        .min(JOIN_CONTEXT);
        if range != plan.original {
            Self::apply_cut_audio(
                &read,
                &snapshot,
                &mut sequence,
                plan,
                range,
                CutAudioAction::Adjust,
            )?;
        } else {
            Self::verify_cut_audio_plan(
                &snapshot,
                &sequence,
                &plan,
                crate::agent::identity(&self.0)?,
            )?;
        }
        read.commit()?;
        if length == 0 {
            return Err(Error::new(
                "CUT_NO_RETAINED_AUDIO",
                "这一端没有可试听的连续保留原音。",
            ));
        }
        let join = if left {
            initial_join.saturating_add(current).saturating_sub(initial)
        } else {
            initial_join
        };
        let (start, end) = if left {
            (join.saturating_sub(length), join)
        } else {
            (
                join,
                join.saturating_add(length).min(sequence.frame_count()),
            )
        };
        if start >= end {
            return Err(unavailable());
        }
        let time = |frame: u64| (frame.saturating_mul(1_000_000) + wave::RATE / 2) / wave::RATE;
        let request =
            super::render::render_request(revision, Some((time(start), time(end))), None)?;
        let audio = sequence.plan(crate::pcm_cache::directory(&self.0), &snapshot, &request)?;
        wave::render_wav(&audio, output, true)
    }

    fn verify_cut_audio_plan(
        snapshot: &Snapshot,
        sequence: &timeline::Sequence,
        plan: &CutAudioPlan,
        project_id: String,
    ) -> Result<()> {
        let verified =
            Self::describe_cut_audio(snapshot, sequence, plan.target.clone(), project_id)
                .map_err(|_| stale())?;
        if plan != &verified {
            return Err(stale());
        }
        Ok(())
    }

    pub(super) fn apply_cut_audio(
        db: &Connection,
        snapshot: &Snapshot,
        sequence: &mut timeline::Sequence,
        plan: CutAudioPlan,
        range: wave::Range,
        action: CutAudioAction,
    ) -> Result<()> {
        let path = db.path().map(Path::new).ok_or_else(stale)?;
        let project_id = crate::agent::identity(path).map_err(|_| stale())?;
        Self::verify_cut_audio_plan(snapshot, sequence, &plan, project_id)?;
        if range.start >= range.end {
            return Err(unavailable());
        }
        let CutAudioAction::Adjust = action;
        let CutAudioTarget::Endpoint { delete_id, edge } = &plan.target;
        let frame = edge.frame(range);
        if !plan.adjustable
            || edge.other().frame(range) != edge.other().frame(plan.original)
            || frame < plan.window.start
            || frame > plan.window.end
        {
            return Err(unavailable());
        }
        if range == plan.original {
            return Ok(());
        }
        let left = *edge == CutEdge::Left;
        let mut identity = sequence
            .cut_text_identity(delete_id, left)
            .ok_or_else(unavailable)?;
        let asset = timeline::find_asset(&snapshot.assets, &plan.asset_id)?;
        if asset.aligned_streams.contains(&plan.stream) {
            let document = Self::read_track_document(db, &plan.asset_id, plan.stream)?;
            let origin = asset.media.start_us.unwrap_or(0);
            let at = |us: i64| wave::to_frame(us.saturating_sub(origin).max(0) as u64);
            identity.sync_words(
                range,
                document
                    .words
                    .iter()
                    .map(|w| (at(w.start_us), at(w.end_us), w.text.as_str())),
            )?;
        }
        let revision = snapshot.revision;
        let edit = sequence.restore_for_recut(delete_id, revision, range, left)?;
        sequence.edit(
            timeline::EditCommand::DeleteRanges { ranges: vec![edit] },
            revision,
            |_, _| Ok(timeline::TraceText::default()),
        )?;
        sequence.retain_cut_text(revision, identity)?;
        Ok(())
    }
}
