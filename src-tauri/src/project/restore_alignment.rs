use super::{
    error::{Error, Result},
    model::Snapshot,
    store::Store,
};
use crate::{timeline, wave};
use rusqlite::Connection;

impl Store {
    pub(super) fn resolve_restore_portion(
        db: &Connection,
        snapshot: &Snapshot,
        sequence: &timeline::Sequence,
        id: &str,
        selection: wave::Range,
    ) -> Result<timeline::RestorePortion> {
        Self::resolve_record_selection(db, snapshot, sequence, id, selection, [true, true])
    }

    fn resolve_record_selection(
        db: &Connection,
        snapshot: &Snapshot,
        sequence: &timeline::Sequence,
        id: &str,
        selection: wave::Range,
        include_margins: [bool; 2],
    ) -> Result<timeline::RestorePortion> {
        let conflict = || {
            Error::new(
                "DELETE_RESTORE_ALIGNMENT_REQUIRED",
                "所选文字没有足够精确的音频边界。",
            )
        };
        let (clip, text, logical) = sequence.deletion_text_source(id).ok_or_else(conflict)?;
        if selection.start >= selection.end || selection.end > text.chars().count() as u64 {
            return Err(conflict());
        }
        let asset = timeline::find_asset(&snapshot.assets, &clip.source_id)?;
        let stream = clip.stream.unwrap_or_else(|| {
            snapshot
                .draft
                .primary_streams
                .get(&asset.id)
                .copied()
                .unwrap_or(asset.media.primary_stream_index)
        });
        let origin = asset.media.start_us.unwrap_or(0);
        let saved = sequence.saved_units(id);
        let document = Self::read_track_document(db, &asset.id, stream);
        if let Ok(doc) = &document {
            let live = source_units(doc, origin, logical);
            if let Ok(portion) = match_selection(clip, text, selection, &live, include_margins) {
                return Ok(portion);
            }
        }
        if saved.is_empty() {
            document?;
            return Err(conflict());
        }
        match_selection(clip, text, selection, saved, include_margins)
    }
}

pub(super) fn source_units(
    doc: &crate::media::TrackDocument,
    origin: i64,
    logical: wave::Range,
) -> Vec<timeline::DeletedUnit> {
    let frame = |us: i64| wave::to_frame(us.saturating_sub(origin).max(0) as u64);
    let first = doc
        .words
        .partition_point(|w| frame(w.end_us) <= logical.start);
    doc.words[first..]
        .iter()
        .take_while(|w| frame(w.start_us) < logical.end)
        .filter_map(|w| {
            let from = frame(w.start_us);
            let to = frame(w.end_us);
            (from >= logical.start && to <= logical.end && from < to)
                .then(|| (from, to, w.text.clone()))
        })
        .collect()
}

fn match_selection(
    clip: &timeline::Clip,
    text: &str,
    selection: wave::Range,
    units: &[timeline::DeletedUnit],
    [include_left, include_right]: [bool; 2],
) -> Result<timeline::RestorePortion> {
    let conflict = || {
        Error::new(
            "DELETE_RESTORE_ALIGNMENT_REQUIRED",
            "所选文字没有足够精确的音频边界。",
        )
    };
    use super::text_delete::audible_char;
    let spoken_before = text
        .chars()
        .take(selection.start as usize)
        .filter(|&c| audible_char(c))
        .count();
    let spoken_through = text
        .chars()
        .take(selection.end as usize)
        .filter(|&c| audible_char(c))
        .count();
    if spoken_before == spoken_through {
        return Err(Error::new(
            "TEXT_HAS_NO_AUDIO",
            "只选中了标点或空格，没有对应的声音。",
        ));
    }
    let mut offset = 0;
    let mut joined = String::new();
    let mut start = None;
    let mut end = None;
    let mut left = String::new();
    let mut right = String::new();
    let mut previous = 0;
    for &(from, to, ref word) in units {
        if from < previous || from >= to {
            return Err(conflict());
        }
        previous = to;
        let next = offset + word.chars().filter(|&c| audible_char(c)).count();
        if next <= spoken_before {
            left.push_str(word);
        } else if offset >= spoken_through {
            right.push_str(word);
        } else {
            // Whole cues already have usable audio bounds, just like ordinary text
            // deletion. Untimed character slices inside those cues still fail closed.
            if offset < spoken_before
                || next > spoken_through
                || from < clip.source_start_frame
                || to > clip.source_end_frame
            {
                return Err(conflict());
            }
            start.get_or_insert(from);
            end = Some(to);
        }
        joined.push_str(word);
        offset = next;
    }
    let (Some(start), Some(end)) = (start, end) else {
        return Err(conflict());
    };
    if !joined
        .chars()
        .filter(|&c| audible_char(c))
        .eq(text.chars().filter(|&c| audible_char(c)))
        || start >= end
    {
        return Err(conflict());
    }
    Ok(timeline::RestorePortion {
        units: units.to_vec(),
        source: super::text_regions::owned_range(
            wave::Range {
                start: clip.source_start_frame,
                end: clip.source_end_frame,
            },
            wave::Range { start, end },
            include_left && !left.chars().any(audible_char),
            include_right && !right.chars().any(audible_char),
        ),
        left,
        right,
    })
}

// Alignment publishes a new transcript revision. Never wait inside the edit
// transaction, and never carry a selection across a change to the sequence.
impl Store {
    pub(super) fn prepare_restore_selection(
        &self,
        revision: u64,
        id: &str,
        selection: wave::Range,
        desktop: bool,
    ) -> Result<u64> {
        use super::{
            speech_jobs::{AlignmentRequest, source_key},
            store::check_revision,
            text_delete::audible_char,
        };
        let snapshot = self.snapshot()?;
        check_revision(&snapshot, revision)?;
        let seq = snapshot.draft.project_sequence(&snapshot.assets)?;
        let Some((clip, text, logical)) = seq.deletion_text_source(id) else {
            return Ok(revision);
        };
        if selection.start >= selection.end || selection.end > text.chars().count() as u64 {
            return Ok(revision);
        }
        let db = self.connect(false)?;
        match Self::resolve_restore_portion(&db, &snapshot, &seq, id, selection) {
            Err(e) if e.code == "DELETE_RESTORE_ALIGNMENT_REQUIRED" => {}
            _ => return Ok(revision),
        }
        let asset = timeline::find_asset(&snapshot.assets, &clip.source_id)?;
        let stream = clip
            .stream
            .or_else(|| snapshot.draft.primary_streams.get(&asset.id).copied())
            .unwrap_or(asset.media.primary_stream_index);
        let document = Self::read_track_document(&db, &asset.id, stream)?;
        drop(db);
        let origin = asset.media.start_us.unwrap_or(0);
        let units = source_units(&document, origin, logical);
        if !units
            .iter()
            .flat_map(|u| u.2.chars())
            .filter(|&c| audible_char(c))
            .eq(text.chars().filter(|&c| audible_char(c)))
        {
            return Ok(revision);
        }
        let boundaries = [selection.start, selection.end].map(|n| {
            text.chars()
                .take(n as usize)
                .filter(|&c| audible_char(c))
                .count()
        });
        if boundaries[0] == boundaries[1] {
            return Ok(revision);
        }
        let unavailable = || {
            Error::new(
                "DELETE_RESTORE_ALIGNMENT_REQUIRED",
                "未能确认所选文字的发音边界。",
            )
        };
        let key = source_key(asset).map_err(|_| unavailable())?;
        let frame = |t: i64| wave::to_frame(t.saturating_sub(origin).max(0) as u64);
        let mut offset = 0;
        let mut requests = Vec::new();
        for cue in &document.words {
            let from = frame(cue.start_us);
            let to = frame(cue.end_us);
            if from < logical.start || to > logical.end || from >= to {
                continue;
            }
            let next = offset + cue.text.chars().filter(|&c| audible_char(c)).count();
            if !cue.character_timed && boundaries.iter().any(|&b| offset < b && b < next) {
                requests.push(AlignmentRequest {
                    asset,
                    stream,
                    source: &key,
                    cue,
                });
            }
            offset = next;
        }
        if requests.is_empty() {
            return Ok(revision);
        }
        self.await_alignment(&requests, desktop)
            .map_err(|_| unavailable())?;
        let latest = self.snapshot()?;
        let current = latest.draft.project_sequence(&latest.assets)?;
        let after = timeline::find_asset(&latest.assets, &clip.source_id)?;
        if current != seq
            || latest.draft.primary_streams != snapshot.draft.primary_streams
            || source_key(after)? != key
        {
            check_revision(&latest, revision)?;
            return Err(unavailable());
        }
        Ok(latest.revision)
    }
}

// Character offsets are relative to the visible concatenation. Empty audio
// records have no width but participate between the two selected endpoints.
pub(super) fn group_selection<'a>(
    seq: &timeline::Sequence,
    ids: &'a [String],
    selection: wave::Range,
) -> Result<Vec<(&'a str, Option<wave::Range>)>> {
    seq.validate_delete_group(ids)?;
    let conflict = || Error::new("DELETE_RESTORE_CONFLICT", "所选文字超出当前连续删除区域。");
    let mut offset = 0;
    let mut bounds = Vec::new();
    for id in ids {
        let start = offset;
        if let Some((_, text, _)) = seq.deletion_text_source(id) {
            offset += text.chars().count() as u64;
        }
        bounds.push(wave::Range { start, end: offset });
    }
    if selection.start >= selection.end || selection.end > offset {
        return Err(conflict());
    }
    let first = bounds
        .iter()
        .position(|r| r.end > selection.start)
        .ok_or_else(conflict)?;
    let last = bounds
        .iter()
        .rposition(|r| r.start < selection.end)
        .ok_or_else(conflict)?;
    // Zero-width legacy gap records on the outside belong to the
    // neighboring text when the selection reaches that edge.
    let from = if selection.start == 0 { 0 } else { first };
    let through = if selection.end == offset {
        ids.len() - 1
    } else {
        last
    };
    Ok((from..=through)
        .map(|i| {
            let span = bounds[i];
            let local = (i == first || i == last).then(|| wave::Range {
                start: selection.start.saturating_sub(span.start),
                end: selection.end.min(span.end) - span.start,
            });
            (ids[i].as_str(), local)
        })
        .collect())
}

impl Store {
    pub(super) fn restore_group_selection(
        transaction: &Connection,
        snapshot: &Snapshot,
        sequence: &mut timeline::Sequence,
        delete_ids: &[String],
        selection: wave::Range,
        revision: u64,
    ) -> Result<()> {
        if sequence.nested_region(delete_ids) {
            let id = sequence.materialize_region(delete_ids)?;
            let portion =
                Self::resolve_restore_portion(transaction, snapshot, sequence, &id, selection)?;
            return sequence.restore_delete(&id, revision, Some(portion));
        }
        let plan = group_selection(sequence, delete_ids, selection)?;
        let count = plan.len();
        for (i, (id, range)) in plan.into_iter().enumerate() {
            // Keep all audio between selected records. At either end of
            // the selection, only extend to a real edge of the whole group.
            let edges = [
                i > 0 || id == delete_ids[0],
                i + 1 < count || id == delete_ids[delete_ids.len() - 1],
            ];
            let portion = range
                .map(|r| {
                    Self::resolve_record_selection(transaction, snapshot, sequence, id, r, edges)
                })
                .transpose()?;
            sequence.restore_delete(id, revision, portion)?;
        }
        Ok(())
    }
}
