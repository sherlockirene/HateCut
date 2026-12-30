//! Deleted audio is absent from the playback sequence. Several missing
//! pieces can therefore share one visible frame. Reconstruct their relative
//! order only when restoring, without replaying any unrelated edit.
use super::{Clip, EditTrace, Movement, Sequence};
use std::collections::{BTreeMap, HashMap, HashSet};

impl EditTrace {
    pub(in crate::timeline) fn map_frames(&mut self, map: impl Fn(u64) -> u64) {
        self.frame = map(self.frame);
        if let Some(item) = &mut self.deletion {
            for frame in &mut item.positions {
                *frame = map(*frame);
            }
        }
    }
}

struct Slot<'a> {
    id: &'a str,
    index: usize,
    clip: &'a Clip,
}

fn contains(piece: &Clip, sample: &Clip) -> bool {
    piece.id == sample.id
        && piece.source_id == sample.source_id
        && piece.stream == sample.stream
        && (piece.source_start_frame..piece.source_end_frame).contains(&sample.source_start_frame)
}

impl Sequence {
    // A sequence cut out of one monotonically ordered occurrence has a
    // unique timeline frame for each interior gap. Only shortcut the same
    // success case as restore_point. Keep its full checks for edge cuts,
    // moved material, multi-piece deletions and overlapping source ranges.
    pub(super) fn restore_points(&self) -> Vec<Option<u64>> {
        let single = self.clips.first().filter(|first| {
            !self.edit_traces.iter().any(|t| t.movement.is_some())
                && self.clips.iter().all(|c| {
                    self.root(c) == self.root(first)
                        && c.stream == first.stream
                        && c.source_id == first.source_id
                        && c.source_start_frame < c.source_end_frame
                })
                && self
                    .clips
                    .windows(2)
                    .all(|pair| pair[0].source_end_frame <= pair[1].source_start_frame)
        });
        let gaps = single.map(|_| {
            self.placed()
                .map(|(c, span)| (c.source_start_frame, span.start))
                .collect::<Vec<_>>()
        });
        let lookup = |trace: &EditTrace| {
            let item = trace.deletion.as_ref()?;
            let [piece] = item.material.as_slice() else {
                return None;
            };
            let first = single?;
            if !item.positions.is_empty()
                || piece.source_start_frame >= piece.source_end_frame
                || piece.id != self.root(first)
                || piece.source_id != first.source_id
                || piece.stream != first.stream
            {
                return None;
            }
            let gaps = gaps.as_ref()?;
            let right = gaps.partition_point(|&(start, _)| start < piece.source_end_frame);
            let left = self.clips.get(right.checked_sub(1)?)?;
            if left.source_end_frame > piece.source_start_frame {
                return None;
            }
            Some(gaps.get(right)?.1)
        };
        self.edit_traces
            .iter()
            .map(|trace| lookup(trace).or_else(|| self.restore_point(trace)))
            .collect()
    }

    pub(super) fn restore_point(&self, trace: &EditTrace) -> Option<u64> {
        let item = trace.deletion.as_ref()?;
        let end = self.frame_count();
        if item.material.is_empty()
            || item.material.iter().any(|piece| {
                self.clips.iter().any(|clip| {
                    self.root(clip) == piece.id
                        && clip.source_id == piece.source_id
                        && clip.stream == piece.stream
                        && clip.source().intersect(piece.source()).is_some()
                })
            })
            || item
                .material
                .iter()
                .any(|p| p.source_start_frame >= p.source_end_frame)
        {
            return None;
        }
        if !item.positions.is_empty() {
            return (item.positions.len() == item.material.len()
                && item.positions.iter().all(|&p| p <= end))
            .then(|| item.positions[0]);
        }
        // A partial restore can strand an older frame on the other side of
        // the inserted material. Only infer gaps in a monotone occurrence.
        if let [piece] = item.material.as_slice()
            && !self.edit_traces.iter().any(|t| t.movement.is_some())
        {
            let mut prior: Option<(&Clip, u64)> = None;
            let mut found = None;
            for (clip, span) in self.placed() {
                if self.root(clip) != piece.id
                    || clip.source_id != piece.source_id
                    || clip.stream != piece.stream
                {
                    prior = None;
                    continue;
                }
                if let Some((prev, end)) = prior {
                    if prev.source_end_frame > clip.source_start_frame {
                        found = None;
                        break;
                    }
                    if prev.source_end_frame <= piece.source_start_frame
                        && piece.source_end_frame <= clip.source_start_frame
                    {
                        found = Some(end);
                    }
                }
                prior = Some((clip, span.end));
            }
            if found.is_some() {
                return found;
            }
        }
        self.deletion_point(item)
            .or_else(|| (trace.frame <= end).then_some(trace.frame))
    }

    pub(super) fn place_restored(&mut self, target: Movement, revision: u64) {
        let mut gaps: BTreeMap<u64, Vec<Slot>> = BTreeMap::new();
        let mut seen = HashSet::new();
        let mut positions = HashMap::new();
        // Reverse edit order: a boundary of an earlier cut may be inside
        // material hidden by a later cut. Audio and text badges share one ID.
        for (trace, point) in self.edit_traces.iter().zip(self.restore_points()).rev() {
            let Some(item) = &trace.deletion else {
                continue;
            };
            if !seen.insert(&item.id) {
                continue;
            }
            let Some(at) = point else {
                continue;
            };
            positions.insert(item.id.clone(), vec![at; item.material.len()]);
            let mut first = 0;
            while first < item.material.len() {
                let frame = item.positions.get(first).copied().unwrap_or(at);
                let mut end = first + 1;
                while end < item.material.len()
                    && item.positions.get(end).copied().unwrap_or(at) == frame
                {
                    end += 1;
                }
                let entries = gaps.entry(frame).or_default();
                let right = item
                    .after
                    .as_ref()
                    .filter(|_| end == item.material.len())
                    .and_then(|sample| entries.iter().position(|s| contains(s.clip, sample)));
                let left = item
                    .before
                    .as_ref()
                    .filter(|_| first == 0)
                    .and_then(|sample| entries.iter().position(|s| contains(s.clip, sample)))
                    .map(|i| i + 1);
                let index = right.or(left).unwrap_or(entries.len());
                entries.splice(
                    index..index,
                    (first..end).map(|index| Slot {
                        id: &item.id,
                        index,
                        clip: &item.material[index],
                    }),
                );
                first = end;
            }
        }
        // Only target pieces add audible frames. A later enclosing cut can
        // now straddle the restored audio, so retain a position per piece.
        let mut added = 0;
        let mut insertions: BTreeMap<u64, Vec<Clip>> = BTreeMap::new();
        for (frame, slots) in gaps {
            for slot in slots {
                if slot.id == target.id {
                    let clip = &target.material[slot.index];
                    added += clip.source().len();
                    insertions.entry(frame).or_default().push(clip.clone());
                } else if let Some(points) = positions.get_mut(slot.id) {
                    points[slot.index] = frame + added;
                }
            }
        }
        self.edit_traces
            .retain(|t| !t.deletion.as_ref().is_some_and(|d| d.id == target.id));
        for trace in &mut self.edit_traces {
            if let Some(item) = &mut trace.deletion
                && let Some(points) = positions.get(&item.id)
            {
                trace.frame = points[0];
                item.positions = if points.iter().all(|&p| p == trace.frame) {
                    Vec::new()
                } else {
                    points.clone()
                };
            } else {
                trace.frame += insertions
                    .range(..=trace.frame)
                    .flat_map(|(_, items)| items)
                    .map(|clip| clip.source().len())
                    .sum::<u64>();
            }
        }
        for (at, material) in insertions.into_iter().rev() {
            self.insert_restored(at, material, revision);
        }
    }
}
