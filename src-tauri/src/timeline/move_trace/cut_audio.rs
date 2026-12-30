use super::{Clip, CutJoin, EditTrace, Range, Sequence, TraceView};
use crate::live::{Error, Result};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Copy)]
pub(crate) struct EndpointSource<'a> {
    pub audio: (&'a Clip, Range, Range, bool),
    pub shade: Option<Range>,
}

pub(crate) struct CutTextIdentity {
    index: usize,
    traces: Vec<EditTrace>,
    removed: Range,
    kept: Option<String>,
    left: bool,
}

impl CutTextIdentity {
    // Keep the prior ownership while the handle is inside a word. Crossing
    // the far edge transfers that whole unit, even after several small slips.
    pub(crate) fn sync_words<'a>(
        &mut self,
        actual: Range,
        words: impl Iterator<Item = (u64, u64, &'a str)>,
    ) -> Result<()> {
        let mut logical = self.removed;
        let frame = if self.left { actual.start } else { actual.end };
        if self.left {
            logical.start = frame;
        } else {
            logical.end = frame;
        }
        let mut before = String::new();
        let mut units = Vec::new();
        for (start, end, text) in words {
            if start >= end
                || end <= actual.start.min(self.removed.start)
                || start >= actual.end.max(self.removed.end)
            {
                continue;
            }
            if start >= self.removed.start && end <= self.removed.end {
                before.push_str(text);
            }
            if start >= actual.start.min(self.removed.start)
                && end <= actual.end.max(self.removed.end)
            {
                units.push((start, end, text.to_owned()));
            }
            if start < frame && frame < end {
                let deleted = start >= self.removed.start && end <= self.removed.end;
                if self.left {
                    logical.start = if deleted { start } else { end.min(logical.end) };
                } else {
                    logical.end = if deleted {
                        end
                    } else {
                        start.max(logical.start)
                    };
                }
            }
        }
        if logical == self.removed {
            return Ok(());
        }
        let saved: String = self
            .traces
            .iter()
            .filter(|t| t.kind == "delete")
            .map(|t| t.text.as_str())
            .collect();
        units.retain(|(s, e, _)| *s >= logical.start && *e <= logical.end);
        let text: String = units.iter().map(|u| u.2.as_str()).collect();
        if text == before {
            self.removed = logical;
            return Ok(());
        }
        if saved != before {
            return Err(Error::new(
                "CUT_AUDIO_CHANGED",
                "原文稿已变化，无法安全同步剪口文字。",
            ));
        }
        let mut trace = self
            .traces
            .iter()
            .find(|t| t.kind == "delete")
            .unwrap_or(&self.traces[0])
            .clone();
        if text.is_empty() {
            trace.kind = "delete_partial".into();
            trace.text = format!(
                "已删除 {:.2} 秒音频",
                actual.len() as f64 / crate::wave::RATE as f64
            );
        } else {
            trace.kind = "delete".into();
            trace.text = text;
        }
        trace.deletion.as_mut().unwrap().units = units;
        self.traces = vec![trace];
        self.removed = logical;
        Ok(())
    }
}

impl Sequence {
    pub(crate) fn cut_join_frame(&self, id: &str) -> Option<u64> {
        self.restore_point(self.cut_trace(id)?)
    }

    /// A retained neighbour must be directly at this splice in both clocks,
    /// from the same original occurrence, asset and stream.
    pub(crate) fn cut_kept_side(
        &self,
        removed: &Clip,
        join: u64,
        frame: u64,
        left: bool,
    ) -> Option<Range> {
        self.adjacent_kept_clip(removed, join, frame, left)
            .map(Clip::source)
    }

    fn adjacent_kept_clip(
        &self,
        removed: &Clip,
        join: u64,
        frame: u64,
        left: bool,
    ) -> Option<&Clip> {
        self.placed().find_map(|(clip, span)| {
            if self.root(clip) != removed.id
                || clip.source_id != removed.source_id
                || clip.stream != removed.stream
            {
                return None;
            }
            let touches = if left {
                span.end == join && clip.source_end_frame == frame
            } else {
                span.start == join && clip.source_start_frame == frame
            };
            touches.then_some(clip)
        })
    }

    /// Only same projected sample *and* contiguous portions of the same original occurrence
    /// permit changing the outside boundaries of a cluster. Same-frame unrelated material
    /// still has one audible join, but must not be edited as a contiguous original.
    fn contiguous_cuts<'a>(
        traces: impl Iterator<Item = &'a EditTrace>,
    ) -> Option<Vec<(&'a str, &'a Clip)>> {
        let mut ids = HashSet::new();
        let mut pieces = Vec::new();
        for trace in traces {
            let Some(item) = &trace.deletion else {
                continue;
            };
            if !ids.insert(item.id.as_str()) {
                continue;
            }
            if item.material.is_empty() || !item.positions.is_empty() {
                return None;
            }
            pieces.extend(item.material.iter().map(|piece| (item.id.as_str(), piece)));
        }
        pieces.sort_by_key(|(_, piece)| piece.source_start_frame);
        if pieces.is_empty()
            || !pieces.windows(2).all(|pair| {
                let (a, b) = (pair[0].1, pair[1].1);
                a.id == b.id
                    && a.source_id == b.source_id
                    && a.stream == b.stream
                    && a.source_end_frame == b.source_start_frame
            })
        {
            return None;
        }
        Some(pieces)
    }

    // Only the complete, current source order is a group. The enclosing
    // transaction discards all changes if any member cannot be restored.
    pub(crate) fn restore_delete_group(&mut self, ids: &[String], revision: u64) -> Result<()> {
        let id = self.materialize_region(ids)?;
        self.restore_delete(&id, revision, None)
    }

    pub(crate) fn nested_region(&self, ids: &[String]) -> bool {
        ids.iter().any(|id| {
            self.cut_trace(id)
                .and_then(|t| t.deletion.as_ref())
                .is_some_and(|d| d.material.len() > 1)
        })
    }

    // Build one source interval in the private working sequence. Replaying
    // independent insertions can interleave the pieces of an enclosing cut.
    pub(crate) fn materialize_region(&mut self, ids: &[String]) -> Result<String> {
        self.validate_delete_group(ids)?;
        let conflict = || Error::new("DELETE_RESTORE_CONFLICT", "无法核验连续原音。");
        let frame = self.cut_join_frame(&ids[0]).ok_or_else(conflict)?;
        let mut region = self.cut_trace(&ids[0]).ok_or_else(conflict)?.clone();
        let pieces = Self::contiguous_cuts(ids.iter().filter_map(|id| self.cut_trace(id)))
            .ok_or_else(conflict)?;
        let mut clip = pieces[0].1.clone();
        clip.source_end_frame = pieces.last().ok_or_else(conflict)?.1.source_end_frame;
        let mut text = String::new();
        let mut units = Vec::new();
        for id in ids {
            if let Some(row) = self
                .edit_traces
                .iter()
                .find(|t| t.kind == "delete" && t.deletion.as_ref().is_some_and(|d| d.id == *id))
            {
                text.push_str(&row.text);
                units.extend_from_slice(self.saved_units(id));
            }
        }
        region.frame = frame;
        if !text.is_empty() {
            region.text = text;
            region.kind = "delete".into();
        }
        let d = region.deletion.as_mut().ok_or_else(conflict)?;
        d.before = frame.checked_sub(1).and_then(|at| self.sample_anchor(at));
        d.after = self.sample_anchor(frame);
        d.material = vec![clip];
        d.units = units;
        d.text_source = None;
        let keys = ids.iter().collect::<HashSet<_>>();
        self.edit_traces
            .retain(|t| !t.deletion.as_ref().is_some_and(|d| keys.contains(&d.id)));
        self.edit_traces.push(region);
        Ok(ids[0].clone())
    }

    pub(crate) fn validate_delete_group(&self, ids: &[String]) -> Result<()> {
        if ids.len() < 2
            || !self
                .projected_edit_traces()
                .iter()
                .any(|view| view.cut_join.as_ref().is_some_and(|join| join.order == ids))
        {
            return Err(Error::new(
                "DELETE_RESTORE_CONFLICT",
                "连续删除区已改变，请重新选择。",
            ));
        }
        Ok(())
    }

    pub(super) fn annotate_cut_joins(&self, views: &mut [TraceView]) {
        let mut groups = BTreeMap::<u64, Vec<usize>>::new();
        for (index, view) in views.iter().enumerate() {
            if view.can_restore == Some(true) && self.edit_traces[index].deletion.is_some() {
                groups.entry(view.frame).or_default().push(index);
            }
        }
        for indices in groups.into_values() {
            let index = indices
                .iter()
                .copied()
                .find(|&i| views[i].kind == "delete")
                .unwrap_or(indices[0]);
            let mut distinct = HashSet::new();
            let records = indices
                .iter()
                .filter_map(|&i| self.edit_traces[i].deletion.as_ref());
            for item in records {
                distinct.insert(item.id.as_str());
            }
            let group = Self::contiguous_cuts(indices.into_iter().map(|i| &self.edit_traces[i]));
            // At an ambiguous multi-source join, keep all restore records but don't
            // present endpoints whose relation to the text cannot be proved.
            if group.is_none()
                && (distinct.len() > 1
                    || self.edit_traces[index]
                        .deletion
                        .as_ref()
                        .is_some_and(|item| !item.positions.is_empty()))
            {
                continue;
            }
            let order = group
                .as_ref()
                .filter(|items| items.len() > 1)
                .map(|items| {
                    let mut seen = HashSet::new();
                    items
                        .iter()
                        .filter(|entry| seen.insert(entry.0))
                        .map(|entry| entry.0.to_owned())
                        .collect()
                })
                .unwrap_or_default();
            let view = &mut views[index];
            let id = view.delete_id.as_deref().unwrap();
            let left = group
                .as_ref()
                .and_then(|g| g.first())
                .map_or(id, |entry| entry.0);
            let right = group
                .as_ref()
                .and_then(|g| g.last())
                .map_or(id, |entry| entry.0);
            view.cut_join = Some(CutJoin {
                left: left.into(),
                right: right.into(),
                order,
            });
        }
    }

    pub(crate) fn cut_endpoint_source(&self, id: &str, left: bool) -> Option<EndpointSource<'_>> {
        let at = self.cut_join_frame(id)?;
        let index = super::restore::RestoreIndex::new(self);
        let related: Vec<_> = self
            .edit_traces
            .iter()
            .filter(|trace| index.point(trace) == Some(at))
            .collect();
        if let Some(group) = Self::contiguous_cuts(related.iter().copied()) {
            let edge = if left { group.first()? } else { group.last()? };
            if edge.0 != id {
                return None;
            }
            let removed = Range {
                start: group.first()?.1.source_start_frame,
                end: group.last()?.1.source_end_frame,
            };
            let piece = edge.1;
            let original = piece.source();
            let neighbours = group.iter().map(|entry| entry.0).collect();
            let bounds = self.endpoint_bounds(piece, at, left, &neighbours);
            return Some(EndpointSource {
                audio: (
                    piece,
                    original,
                    bounds.unwrap_or(original),
                    bounds.is_some(),
                ),
                shade: Some(removed),
            });
        }
        let item = self.cut_trace(id)?.deletion.as_ref()?;
        if !item.positions.is_empty()
            || related
                .iter()
                .filter_map(|trace| trace.deletion.as_ref())
                .any(|member| member.id != id)
        {
            return None;
        }
        let piece = if left {
            item.material.first()?
        } else {
            item.material.last()?
        };
        let range = piece.source();
        Some(EndpointSource {
            audio: (piece, range, range, false),
            shade: None,
        })
    }

    /// Endpoint edits follow only their own deleted piece and the exact
    /// touching retained clip. Other edits limit the outward movement, not
    /// the ability to return some of this endpoint's own missing samples.
    fn endpoint_bounds(
        &self,
        piece: &Clip,
        at: u64,
        left: bool,
        group: &HashSet<&str>,
    ) -> Option<Range> {
        let mut bounds = piece.source();
        let frame = if left { bounds.start } else { bounds.end };
        if let Some(kept) = self.cut_kept_side(piece, at, frame, left) {
            // Leave at least one existing sample, so the adjacent occurrence
            // and its alignment remain identifiable by the same clip.
            if left {
                bounds.start = kept.start + 1;
            } else {
                bounds.end = kept.end - 1;
            }
        }
        let index = super::restore::RestoreIndex::new(self);
        for trace in &self.edit_traces {
            if trace
                .deletion
                .as_ref()
                .is_some_and(|item| group.contains(item.id.as_str()))
            {
                continue;
            }
            let origin = trace
                .movement
                .as_ref()
                .and_then(|item| self.move_origin(item).0);
            let positions = trace
                .deletion
                .as_ref()
                .into_iter()
                .flat_map(|entry| entry.positions.iter().copied());
            for other in std::iter::once(index.point(trace).unwrap_or(trace.frame))
                .chain(origin)
                .chain(positions)
            {
                if other == at {
                    return None;
                }
                // Keep the nearest unrelated event distinct: do not trim
                // across or right up to it and collapse two real cuts.
                if left && other < at {
                    bounds.start = bounds.start.max(frame.saturating_sub(at - other - 1));
                } else if !left && other > at {
                    bounds.end = bounds.end.min(frame.saturating_add(other - at - 1));
                }
            }
        }
        Some(bounds)
    }

    pub(crate) fn restore_for_recut(
        &mut self,
        id: &str,
        revision: u64,
        range: Range,
        left: bool,
    ) -> Result<Range> {
        let conflict = || Error::new("CUT_AUDIO_CHANGED", "这一处和其他剪辑相邻，暂不能调整。");
        let (clip, original, bounds, adjustable) = self
            .cut_endpoint_source(id, left)
            .ok_or_else(conflict)?
            .audio;
        if !adjustable || range.start >= range.end || bounds.intersect(range) != Some(range) {
            return Err(conflict());
        }
        let clip = clip.clone();
        self.restore_delete(id, revision, None)?;
        let mut middle = self.placed().filter(|(candidate, _)| {
            self.root(candidate) == clip.id
                && candidate.source_id == clip.source_id
                && candidate.stream == clip.stream
                && candidate.source() == original
        });
        let (_, restored) = middle.next().ok_or_else(conflict)?;
        if middle.next().is_some() {
            return Err(conflict());
        }
        let at = |frame: u64| {
            if frame >= original.start {
                restored.start.checked_add(frame - original.start)
            } else {
                restored.start.checked_sub(original.start - frame)
            }
        };
        let edit = Range {
            start: at(range.start).ok_or_else(conflict)?,
            end: at(range.end).ok_or_else(conflict)?,
        };
        let mut cursor = edit.start;
        for (candidate, placed) in self.placed() {
            let Some(overlap) = edit.intersect(placed) else {
                continue;
            };
            if self.root(candidate) != clip.id
                || candidate.source_id != clip.source_id
                || candidate.stream != clip.stream
                || overlap.start != cursor
                || candidate.source_start_frame + (overlap.start - placed.start)
                    != range.start + (cursor - edit.start)
            {
                return Err(conflict());
            }
            cursor = overlap.end;
        }
        if cursor != edit.end {
            return Err(conflict());
        }
        Ok(edit)
    }

    pub(crate) fn cut_text_identity(&self, id: &str, left: bool) -> Option<CutTextIdentity> {
        let first = self.cut_trace(id)?;
        let item = first.deletion.as_ref()?;
        let [piece] = item.material.as_slice() else {
            return None;
        };
        let index = self
            .edit_traces
            .iter()
            .position(|trace| std::ptr::eq(trace, first))?;
        let traces = self
            .edit_traces
            .iter()
            .filter(|trace| trace.deletion.as_ref().is_some_and(|entry| entry.id == id))
            .cloned()
            .collect();
        let at = self.restore_point(first)?;
        let frame = if left {
            piece.source_start_frame
        } else {
            piece.source_end_frame
        };
        let kept = self
            .adjacent_kept_clip(piece, at, frame, left)
            .map(|clip| clip.id.clone());
        Some(CutTextIdentity {
            index,
            traces,
            removed: item.text_source.unwrap_or(piece.source()),
            kept,
            left,
        })
    }

    pub(crate) fn retain_cut_text(
        &mut self,
        revision: u64,
        identity: CutTextIdentity,
    ) -> Result<()> {
        let head = format!("delete-{revision}-");
        let generated = self
            .edit_traces
            .iter()
            .rposition(|trace| {
                trace
                    .deletion
                    .as_ref()
                    .is_some_and(|entry| entry.id.starts_with(&head))
            })
            .ok_or_else(|| Error::new("CUT_AUDIO_CHANGED", "无法保留删痕文字。"))?;
        let fresh = self.edit_traces.remove(generated);
        let mut item = fresh.deletion.unwrap();
        let old = identity.traces[0].deletion.as_ref().unwrap();
        item.id.clone_from(&old.id);
        item.units.clone_from(&old.units);
        // The untouched side may be anchored *inside* a neighbouring deleted
        // interval. Replacing it with a new far-side live sample would lose
        // restore ordering and produce a phantom internal splice.
        if identity.left {
            item.after.clone_from(&old.after);
        } else {
            item.before.clone_from(&old.before);
        }
        let [removed] = item.material.as_slice() else {
            return Err(Error::new(
                "CUT_AUDIO_CHANGED",
                "剪口已不在同一段连续原音内。",
            ));
        };
        if let Some(kept) = &identity.kept {
            self.fold_new_endpoint_fragment(
                kept,
                &old.material[0],
                removed,
                identity.left,
                revision,
            );
        }
        item.text_source = Some(identity.removed);
        let index = identity.index.min(self.edit_traces.len());
        self.edit_traces.splice(
            index..index,
            identity.traces.into_iter().map(|mut trace| {
                trace.frame = fresh.frame;
                trace.deletion = Some(item.clone());
                trace
            }),
        );
        Ok(())
    }

    /// The restore/re-cut primitives split clips automatically. Merge only the
    /// newly returned fragment into its original touching clip: moving the cut
    /// cannot create a second audible seam or replace the existing clip ID.
    fn fold_new_endpoint_fragment(
        &mut self,
        kept: &str,
        old: &Clip,
        next: &Clip,
        left: bool,
        revision: u64,
    ) {
        let returned = if left {
            Range {
                start: old.source_start_frame,
                end: next.source_start_frame,
            }
        } else {
            Range {
                start: next.source_end_frame,
                end: old.source_end_frame,
            }
        };
        if returned.start >= returned.end {
            return;
        }
        let Some(index) = self.clips.iter().position(|clip| clip.id == kept) else {
            return;
        };
        let neighbor = if left {
            Some(index + 1)
        } else {
            index.checked_sub(1)
        };
        let Some((other, extra)) =
            neighbor.and_then(|index| self.clips.get(index).map(|clip| (index, clip)))
        else {
            return;
        };
        if !extra.id.starts_with(&format!("restore-{revision}-"))
            || extra.source() != returned
            || self.root(extra) != old.id
            || extra.source_id != old.source_id
            || extra.stream != old.stream
        {
            return;
        }
        let original = &mut self.clips[index];
        if left && original.source_end_frame == returned.start {
            original.source_end_frame = returned.end;
        } else if !left && original.source_start_frame == returned.end {
            original.source_start_frame = returned.start;
        } else {
            return;
        }
        let fragment = self.clips.remove(other);
        self.lineage.remove(&fragment.id);
    }

    /// An audio-only slip leaves the text edge at the prior logical source
    /// range. Only apply it to the exact retained neighbours of a live splice.
    pub(crate) fn manuscript_cut_ranges(&self) -> BTreeMap<&str, Range> {
        let mut result = BTreeMap::new();
        let mut seen = HashSet::new();
        let mut index = None;
        let mut placed = Vec::new();
        for trace in &self.edit_traces {
            let Some(item) = &trace.deletion else {
                continue;
            };
            let Some(logical) = item.text_source else {
                continue;
            };
            let [piece] = item.material.as_slice() else {
                continue;
            };
            if !seen.insert(&item.id) {
                continue;
            }
            if logical == piece.source() {
                continue;
            }
            let lookup = index.get_or_insert_with(|| {
                placed.extend(self.placed());
                super::restore::RestoreIndex::new(self)
            });
            let Some(join) = lookup.point(trace) else {
                continue;
            };
            let first = placed.partition_point(|(_, at)| at.end < join);
            for (clip, at) in placed[first..]
                .iter()
                .take_while(|(_, at)| at.start <= join)
                .filter(|(clip, _)| {
                    self.root(clip) == piece.id
                        && clip.source_id == piece.source_id
                        && clip.stream == piece.stream
                })
            {
                if at.end == join && clip.source_end_frame == piece.source_start_frame {
                    if logical.start != piece.source_start_frame {
                        result
                            .entry(clip.id.as_str())
                            .or_insert_with(|| clip.source())
                            .end = logical.start;
                    }
                } else if at.start == join
                    && clip.source_start_frame == piece.source_end_frame
                    && logical.end != piece.source_end_frame
                {
                    result
                        .entry(clip.id.as_str())
                        .or_insert_with(|| clip.source())
                        .start = logical.end;
                }
            }
        }
        result
    }
}
