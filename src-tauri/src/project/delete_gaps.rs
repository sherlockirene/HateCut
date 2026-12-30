//! A retained interval is a review candidate, never proof of silence.
use super::{
    error::{Error, Result},
    model::Snapshot,
    store::{Store, check_revision},
};
use crate::{
    timeline::{self, Sequence},
    wave::{self, Range},
};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GapReview {
    revision: u64,
    sample_rate: u64,
    ranges: Vec<Range>,
}

fn changed() -> Error {
    Error::new(
        "DELETE_GAPS_CHANGED",
        "间隔已变更或无法确认，请重新检查删除痕迹。",
    )
}

fn key(id: &str) -> Option<(u64, u64)> {
    let (rev, index) = id.strip_prefix("delete-")?.split_once('-')?;
    Some((rev.parse().ok()?, index.parse().ok()?))
}

impl Store {
    pub fn review_delete_gaps(&self, revision: u64, id: &str) -> Result<GapReview> {
        let mut db = self.connect(false)?;
        let read = db.transaction()?;
        let snapshot = Self::read(&read)?.current.with_routes();
        check_revision(&snapshot, revision)?;
        let seq = snapshot.draft.project_sequence(&snapshot.assets)?;
        let ranges = Self::gap_candidates(&read, &snapshot, &seq, id)?;
        Ok(GapReview {
            revision,
            sample_rate: wave::RATE,
            ranges,
        })
    }

    fn gap_candidates(
        db: &Connection,
        snapshot: &Snapshot,
        seq: &Sequence,
        id: &str,
    ) -> Result<Vec<Range>> {
        let (batch, selected) = key(id).ok_or_else(changed)?;
        let traces = seq.projected_edit_traces();
        let sources = seq.deletion_sources(&traces);
        let mut records = BTreeMap::new();
        for trace in &traces {
            if trace.has_deleted_text()
                && let Some(name) = trace.review_id()
                && let Some((rev, index)) = key(name)
                && rev == batch
            {
                records.insert(index, (name, trace.frame));
            }
        }
        if !records.contains_key(&selected) {
            return Err(changed());
        }
        let mut candidates = BTreeMap::new();
        let mut docs = BTreeMap::new();
        for (&index, &(left, start)) in &records {
            let Some(next) = index.checked_add(1) else {
                continue;
            };
            let Some(&(right, end)) = records.get(&next) else {
                continue;
            };
            // A previous partial repair may already have grouped the outer
            // records. Only the facing edges of the two joins can qualify.
            if start >= end
                || !traces
                    .iter()
                    .any(|t| t.frame == start && t.join_edges().is_some_and(|(_, r)| r == left))
                || !traces
                    .iter()
                    .any(|t| t.frame == end && t.join_edges().is_some_and(|(l, _)| l == right))
                || traces.iter().any(|t| start < t.frame && t.frame < end)
            {
                continue;
            }
            let (Some(a), Some(b)) = (sources.get(left).copied(), sources.get(right).copied())
            else {
                continue;
            };
            // Require one intact retained clip exactly bounded by both original cuts.
            let Some((clip, _)) = seq.placed().find(|(_, r)| r.start == start && r.end == end)
            else {
                continue;
            };
            if a.id != b.id
                || seq.root(clip) != a.id
                || a.stream != b.stream
                || a.stream != clip.stream
                || a.source_id != b.source_id
                || a.source_id != clip.source_id
                || a.source_end_frame != clip.source_start_frame
                || b.source_start_frame != clip.source_end_frame
            {
                continue;
            }
            let range = Range { start, end };
            let text = Self::describe_timeline_range(db, snapshot, &mut docs, seq, range)?;
            if !text.partial && text.text.is_empty() {
                candidates.insert(index, range);
            }
        }
        // Do not reach across a missing record, a restored word or a moved section.
        let mut first = selected;
        while first > 0 && candidates.contains_key(&(first - 1)) {
            first -= 1;
        }
        let mut gaps = Vec::new();
        while let Some(range) = candidates.get(&first) {
            gaps.push(*range);
            first += 1;
        }
        Ok(gaps)
    }

    pub(super) fn repair_delete_gaps(
        db: &Connection,
        snapshot: &Snapshot,
        seq: &mut Sequence,
        id: &str,
        ranges: Vec<Range>,
    ) -> Result<()> {
        let allowed = Self::gap_candidates(db, snapshot, seq, id)?;
        if ranges.is_empty()
            || ranges.iter().any(|r| !allowed.contains(r))
            || ranges.windows(2).any(|w| w[0].end > w[1].start)
        {
            return Err(changed());
        }
        // Adjacent timeline ranges represent distinct original intervals. Preserve
        // each restore ID and source order inside one undoable transaction.
        for range in ranges.into_iter().rev() {
            seq.edit(
                timeline::EditCommand::DeleteRanges {
                    ranges: vec![range],
                },
                snapshot.revision,
                |_, _| Ok(timeline::TraceText::default()),
            )?;
        }
        Ok(())
    }
}
