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

type Source<'a> = (&'a str, &'a str, Option<usize>);
struct Placed<'a> {
    clip: &'a Clip,
    start: u64,
    ordinal: usize,
}
#[derive(Default)]
struct Occurrence<'a> {
    ranges: Vec<Placed<'a>>,
    reordered: bool,
    ambiguous: bool,
}

// This index lives for one immutable sequence only. A repeated recording
// with a different root is a distinct occurrence even at identical frames.
pub(super) struct RestoreIndex<'a> {
    seq: &'a Sequence,
    sources: HashMap<Source<'a>, Occurrence<'a>>,
    moved: bool,
    end: u64,
}

impl<'a> RestoreIndex<'a> {
    pub(super) fn new(seq: &'a Sequence) -> Self {
        let mut sources = HashMap::<_, Occurrence>::new();
        for (ordinal, (clip, span)) in seq.placed().enumerate() {
            let group = sources
                .entry((seq.root(clip), clip.source_id.as_str(), clip.stream))
                .or_default();
            group.ambiguous |= clip.source_start_frame >= clip.source_end_frame;
            group.ranges.push(Placed {
                clip,
                start: span.start,
                ordinal,
            });
        }
        for group in sources.values_mut() {
            let ordered = |p: &[Placed]| p[0].clip.source_end_frame <= p[1].clip.source_start_frame;
            group.reordered = !group.ranges.windows(2).all(ordered);
            if group.reordered {
                group
                    .ranges
                    .sort_unstable_by_key(|p| p.clip.source_start_frame);
                group.ambiguous |= !group.ranges.windows(2).all(ordered);
            }
        }
        Self {
            seq,
            sources,
            moved: seq.edit_traces.iter().any(|t| t.movement.is_some()),
            end: seq.frame_count(),
        }
    }

    fn group<'b>(&'b self, c: &'b Clip) -> Option<&'b Occurrence<'b>> {
        self.sources
            .get(&(c.id.as_str(), c.source_id.as_str(), c.stream))
    }

    fn resolve(&self, c: &Clip) -> Option<u64> {
        let group = self.group(c)?;
        if group.ambiguous {
            return self.seq.resolve_sample(c);
        }
        let x = c.source_start_frame;
        let i = group
            .ranges
            .partition_point(|r| r.clip.source_end_frame <= x);
        let r = group.ranges.get(i)?;
        (r.clip.source_start_frame <= x).then(|| r.start + (x - r.clip.source_start_frame))
    }

    pub(super) fn point(&self, trace: &EditTrace) -> Option<u64> {
        let item = trace.deletion.as_ref()?;
        if item.material.is_empty() {
            return None;
        }
        for piece in &item.material {
            if piece.source_start_frame >= piece.source_end_frame {
                return None;
            }
            let Some(group) = self.group(piece) else {
                continue;
            };
            if group.ambiguous || (!self.moved && group.reordered) {
                return self.seq.restore_point(trace);
            }
            let ranges = &group.ranges;
            let i = ranges.partition_point(|r| r.clip.source_end_frame <= piece.source_start_frame);
            if ranges
                .get(i)
                .is_some_and(|r| r.clip.source_start_frame < piece.source_end_frame)
            {
                return None;
            }
            // Only infer a gap between timeline neighbours, never across an insertion.
            if !self.moved
                && item.material.len() == 1
                && item.positions.is_empty()
                && i > 0
                && let Some(right) = ranges.get(i)
                && ranges[i - 1].ordinal + 1 == right.ordinal
            {
                return Some(right.start);
            }
        }
        if !item.positions.is_empty() {
            return item.saved_position(self.end);
        }
        if self.seq.clips.is_empty() && item.before.is_none() && item.after.is_none() {
            return Some(0);
        }
        let (frame, exact) = Sequence::origin_with(item, |c| self.resolve(c), || self.end);
        frame
            .filter(|_| exact)
            .or_else(|| (trace.frame <= self.end).then_some(trace.frame))
    }
}

impl Movement {
    fn saved_position(&self, end: u64) -> Option<u64> {
        (self.positions.len() == self.material.len() && self.positions.iter().all(|&p| p <= end))
            .then(|| self.positions[0])
    }
}

impl Sequence {
    pub(super) fn restore_points(&self) -> Vec<Option<u64>> {
        if self.edit_traces.is_empty() {
            return Vec::new();
        }
        let index = RestoreIndex::new(self);
        self.edit_traces.iter().map(|t| index.point(t)).collect()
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
            return item.saved_position(end);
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
