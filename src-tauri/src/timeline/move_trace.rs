mod cut_audio;
mod restore;
use super::{Clip, EditTrace, Sequence, TraceText};
use crate::{
    live::{Error, Result},
    wave::Range,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Movement {
    pub(super) id: String,
    before: Option<Clip>,
    after: Option<Clip>,
    pub(super) material: Vec<Clip>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) units: Vec<super::DeletedUnit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text_source: Option<Range>,
    // Only needed when another restoration separates the missing pieces.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    positions: Vec<u64>,
}

pub(crate) struct RestorePortion {
    pub(crate) units: Vec<super::DeletedUnit>,
    pub(crate) source: Range,
    pub(crate) left: String,
    pub(crate) right: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TraceView {
    #[serde(rename = "id", skip_serializing_if = "Option::is_none")]
    fallback_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    pub(crate) frame: u64,
    kind: String,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    move_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    delete_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from_frame: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    can_restore: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    audio_frames: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cut_join: Option<CutJoin>,
}

#[derive(Serialize)]
pub(super) struct CutJoin {
    left: String,
    right: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    order: Vec<String>,
}

impl TraceView {
    pub(crate) fn review_id(&self) -> Option<&str> {
        self.move_id
            .as_deref()
            .or(self.delete_id.as_deref())
            .or(self.fallback_id.as_deref())
    }

    pub(crate) fn is_reviewable(&self) -> bool {
        self.kind != "insert"
    }

    pub(crate) fn join_edges(&self) -> Option<(&str, &str)> {
        self.cut_join
            .as_ref()
            .map(|join| (join.left.as_str(), join.right.as_str()))
    }

    pub(crate) fn has_deleted_text(&self) -> bool {
        self.kind == "delete"
    }
}

impl Sequence {
    pub(crate) fn trace_count(&self) -> usize {
        self.edit_traces.len()
    }

    pub(crate) fn explain_cleanup(
        &mut self,
        from: usize,
        reasons: &std::collections::BTreeMap<u64, &str>,
    ) {
        for trace in &mut self.edit_traces[from..] {
            let reason = reasons.get(&trace.frame).copied().unwrap_or("口语清理");
            trace.reason = Some(format!("自动精剪 · {reason}"));
        }
    }
    pub(crate) fn explain_traces(&mut self, from: usize, reason: &str) {
        for trace in &mut self.edit_traces[from..] {
            trace.reason = Some(reason.to_owned());
        }
    }

    fn source_pieces(&self, range: Range) -> Vec<Clip> {
        let mut pieces: Vec<Clip> = Vec::new();
        for (clip, placed) in self.placed() {
            let Some(overlap) = placed.intersect(range) else {
                continue;
            };
            let from = clip.source_start_frame + overlap.start - placed.start;
            let to = from + overlap.len();
            let occurrence = self.root(clip);
            if let Some(last) = pieces.last_mut().filter(|previous| {
                previous.id == occurrence
                    && previous.source_id == clip.source_id
                    && previous.stream == clip.stream
                    && previous.source_end_frame == from
            }) {
                last.source_end_frame = to;
            } else {
                pieces.push(Clip {
                    id: occurrence.to_owned(),
                    source_start_frame: from,
                    source_end_frame: to,
                    ..clip.clone()
                });
            }
        }
        pieces
    }

    fn sample_anchor(&self, frame: u64) -> Option<Clip> {
        self.source_pieces(Range {
            start: frame,
            end: frame + 1,
        })
        .pop()
    }

    fn resolve_sample(&self, anchor: &Clip) -> Option<u64> {
        let mut matches = self.placed().filter_map(|(clip, placed)| {
            let source = anchor.source_start_frame;
            (self.root(clip) == anchor.id
                && clip.source_id == anchor.source_id
                && clip.stream == anchor.stream
                && (clip.source_start_frame..clip.source_end_frame).contains(&source))
            .then(|| placed.start + source - clip.source_start_frame)
        });
        let frame = matches.next()?;
        matches.next().is_none().then_some(frame)
    }

    pub(super) fn capture_move(&self, start: u64, end: u64, revision: u64) -> Movement {
        Movement {
            id: (0..)
                .map(|index| format!("move-{revision}-{index}"))
                .find(|id| {
                    !self.edit_traces.iter().any(|trace| {
                        trace
                            .movement
                            .as_ref()
                            .is_some_and(|movement| movement.id == *id)
                    })
                })
                .expect("each edit has a finite number of moves"),
            before: start
                .checked_sub(1)
                .and_then(|frame| self.sample_anchor(frame)),
            after: self.sample_anchor(end),
            positions: vec![],
            units: vec![],
            text_source: None,
            material: self.source_pieces(Range { start, end }),
        }
    }

    pub(super) fn capture_deletion(&self, cut: Range, revision: u64, index: usize) -> Movement {
        Movement {
            id: format!("delete-{revision}-{index}"),
            before: cut
                .start
                .checked_sub(1)
                .and_then(|frame| self.sample_anchor(frame)),
            after: self.sample_anchor(cut.end),
            positions: vec![],
            units: vec![],
            text_source: None,
            material: self.source_pieces(cut),
        }
    }

    fn deletion_point(&self, deletion: &Movement) -> Option<u64> {
        if self.clips.is_empty() && deletion.before.is_none() && deletion.after.is_none() {
            return Some(0);
        }
        let (frame, exact) = self.move_origin(deletion);
        frame.filter(|_| exact)
    }

    fn move_origin(&self, movement: &Movement) -> (Option<u64>, bool) {
        Self::origin_with(
            movement,
            |sample| self.resolve_sample(sample),
            || self.frame_count(),
        )
    }

    fn origin_with(
        movement: &Movement,
        resolve: impl Fn(&Clip) -> Option<u64>,
        end: impl FnOnce() -> u64,
    ) -> (Option<u64>, bool) {
        let before = movement
            .before
            .as_ref()
            .and_then(&resolve)
            .map(|frame| frame + 1);
        let after = movement.after.as_ref().and_then(resolve);
        let exact = match (&movement.before, &movement.after, before, after) {
            (Some(_), Some(_), Some(left), Some(right)) => left == right,
            (None, Some(_), _, Some(right)) => right == 0,
            (Some(_), None, Some(left), _) => left == end(),
            _ => false,
        };
        (after.or(before), exact)
    }

    fn moved_range(&self, movement: &Movement) -> Option<Range> {
        let start = self.resolve_sample(movement.material.first()?)?;
        let length = movement
            .material
            .iter()
            .map(|clip| clip.source_end_frame - clip.source_start_frame)
            .sum::<u64>();
        let range = Range {
            start,
            end: start + length,
        };
        (range.end <= self.frame_count() && self.source_pieces(range) == movement.material)
            .then_some(range)
    }

    fn legacy_gap(&self, index: usize) -> Option<Movement> {
        let trace = self.edit_traces.get(index)?;
        if trace.kind != "delete" || trace.deletion.is_some() || trace.frame == 0 {
            return None;
        }
        let left = self.sample_anchor(trace.frame - 1)?;
        let right = self.sample_anchor(trace.frame)?;
        if left.id != right.id
            || left.source_id != right.source_id
            || left.stream != right.stream
            || left.source_end_frame >= right.source_start_frame
        {
            return None;
        }
        let material = vec![Clip {
            source_start_frame: left.source_end_frame,
            source_end_frame: right.source_start_frame,
            ..left.clone()
        }];
        Some(Movement {
            id: format!("legacy-delete-{index}"),
            before: Some(left),
            after: Some(right),
            positions: vec![],
            units: vec![],
            text_source: None,
            material,
        })
    }

    pub(crate) fn recover_legacy_delete(
        &mut self,
        id: &str,
        prior: &Self,
        applied: &Self,
        verify_text: impl FnOnce(Range, &str) -> Result<bool>,
    ) -> Result<bool> {
        let Some(index) = id
            .strip_prefix("legacy-delete-")
            .and_then(|index| index.parse::<usize>().ok())
        else {
            return Ok(false);
        };
        let Some(deletion) = self.legacy_gap(index) else {
            return Ok(false);
        };
        let Some(start) = deletion
            .before
            .as_ref()
            .and_then(|anchor| prior.resolve_sample(anchor))
            .map(|frame| frame + 1)
        else {
            return Ok(false);
        };
        let Some(end) = deletion
            .after
            .as_ref()
            .and_then(|anchor| prior.resolve_sample(anchor))
        else {
            return Ok(false);
        };
        let range = Range { start, end };
        let text = &self.edit_traces[index].text;
        let applied_trace = applied.deletion_point(&deletion).is_some_and(|frame| {
            applied
                .edit_traces
                .iter()
                .any(|trace| trace.kind == "delete" && trace.frame == frame && trace.text == *text)
        });
        if start >= end
            || !applied_trace
            || prior.source_pieces(range) != deletion.material
            || !verify_text(range, text)?
        {
            return Ok(false);
        }
        let frame = self.edit_traces[index].frame;
        self.edit_traces[index].deletion = Some(deletion.clone());
        // Old cuts through a cue can carry both a text trace and an audio-only badge.
        let same = self
            .edit_traces
            .iter()
            .filter(|trace| trace.frame == frame)
            .count();
        if same == 2
            && let Some(trace) = self.edit_traces.iter_mut().find(|trace| {
                trace.frame == frame && trace.kind == "delete_partial" && trace.deletion.is_none()
            })
        {
            trace.deletion = Some(deletion);
        }
        Ok(true)
    }

    pub(crate) fn projected_edit_traces(&self) -> Vec<TraceView> {
        let points = self.restore_points();
        let mut views: Vec<_> = self
            .edit_traces
            .iter()
            .enumerate()
            .map(|(index, trace)| {
                let mut view = TraceView {
                    fallback_id: None,
                    reason: trace.reason.clone(),
                    frame: trace.frame,
                    kind: trace.kind.clone(),
                    text: trace.text.clone(),
                    move_id: None,
                    delete_id: None,
                    from_frame: None,
                    can_restore: None,
                    audio_frames: None,
                    cut_join: None,
                };
                if let Some(movement) = &trace.movement {
                    let (origin, exact) = self.move_origin(movement);
                    let moved = self.moved_range(movement);
                    let destination = movement
                        .material
                        .first()
                        .and_then(|clip| self.resolve_sample(clip));
                    view.frame = destination.unwrap_or(trace.frame);
                    view.move_id = Some(movement.id.clone());
                    view.from_frame = origin;
                    view.can_restore = Some(exact && moved.is_some());
                }
                if let Some(deletion) = &trace.deletion {
                    let point = points[index];
                    view.frame = point.unwrap_or(trace.frame);
                    view.delete_id = Some(deletion.id.clone());
                    view.can_restore = Some(point.is_some());
                    if point.is_some()
                        && let [piece] = deletion.material.as_slice()
                    {
                        view.audio_frames = Some(piece.source().len());
                    }
                }
                if view.delete_id.is_none() && self.legacy_gap(index).is_some() {
                    view.delete_id = Some(format!("legacy-delete-{index}"));
                    view.can_restore = Some(true);
                }
                if view.is_reviewable() && view.review_id().is_none() {
                    view.fallback_id = Some(format!("trace-{index}"));
                }
                view
            })
            .collect();
        self.annotate_cut_joins(&mut views);
        views
    }

    fn cut_trace(&self, id: &str) -> Option<&EditTrace> {
        self.edit_traces
            .iter()
            .find(|t| t.deletion.as_ref().is_some_and(|d| d.id == id))
    }

    pub(crate) fn saved_units(&self, id: &str) -> &[super::DeletedUnit] {
        self.cut_trace(id)
            .and_then(|t| t.deletion.as_ref())
            .map_or(&[], |d| d.units.as_slice())
    }

    // Match cut_trace's first-record semantics even for a split deletion.
    // The views were projected from this same immutable sequence.
    pub(crate) fn deletion_sources(
        &self,
        views: &[TraceView],
    ) -> std::collections::HashMap<&str, &Clip> {
        debug_assert_eq!(views.len(), self.edit_traces.len());
        let mut seen = HashSet::new();
        self.edit_traces
            .iter()
            .zip(views)
            .filter_map(|(trace, view)| {
                let item = trace.deletion.as_ref()?;
                if !seen.insert(item.id.as_str()) || view.can_restore != Some(true) {
                    return None;
                }
                let [piece] = item.material.as_slice() else {
                    return None;
                };
                Some((item.id.as_str(), piece))
            })
            .collect()
    }

    pub(crate) fn deletion_audio_source(&self, id: &str) -> Option<&Clip> {
        let trace = self.cut_trace(id)?;
        self.restore_point(trace)?;
        let item = trace.deletion.as_ref()?;
        let [piece] = item.material.as_slice() else {
            return None;
        };
        Some(piece)
    }

    pub(crate) fn deletion_text_source(&self, id: &str) -> Option<(&Clip, &str, Range)> {
        let mut matches = self.edit_traces.iter().filter(|trace| {
            trace.kind == "delete" && trace.deletion.as_ref().is_some_and(|item| item.id == id)
        });
        let trace = matches.next()?;
        let deleted = trace.deletion.as_ref()?;
        let [piece] = deleted.material.as_slice() else {
            return None;
        };
        (trace.kind == "delete" && matches.next().is_none()).then_some((
            piece,
            trace.text.as_str(),
            deleted.text_source.unwrap_or(piece.source()),
        ))
    }

    pub(crate) fn restore_delete(
        &mut self,
        id: &str,
        revision: u64,
        portion: Option<RestorePortion>,
    ) -> Result<()> {
        let index = self
            .edit_traces
            .iter()
            .position(|trace| {
                trace
                    .deletion
                    .as_ref()
                    .is_some_and(|deletion| deletion.id == id)
            })
            .ok_or_else(|| Error::new("DELETE_NOT_FOUND", "找不到这条可恢复的删除记录。"))?;
        let trace = &self.edit_traces[index];
        let mut deletion = trace.deletion.clone().expect("matched deletion");
        let reason = trace.reason.clone();
        let conflict = || {
            Error::new(
                "DELETE_RESTORE_CONFLICT",
                "剪口附近已再次编辑，无法安全恢复。",
            )
        };
        let at = self.restore_point(trace).ok_or_else(conflict)?;
        let mut remaining = Vec::new();
        if let Some(portion) = portion {
            let [piece] = deletion.material.as_mut_slice() else {
                return Err(conflict());
            };
            let restored = Clip {
                source_start_frame: portion.source.start,
                source_end_frame: portion.source.end,
                ..piece.clone()
            };
            if restored.source_start_frame >= restored.source_end_frame
                || piece.source().intersect(restored.source()) != Some(restored.source())
            {
                return Err(conflict());
            }
            if piece.source_start_frame < restored.source_start_frame {
                remaining.push(EditTrace {
                    reason: reason.clone(),
                    frame: at,
                    kind: "delete".into(),
                    text: portion.left,
                    movement: None,
                    deletion: Some(Movement {
                        units: portion
                            .units
                            .iter()
                            .filter(|u| u.1 <= restored.source_start_frame)
                            .cloned()
                            .collect(),
                        id: format!("delete-{revision}-left"),
                        before: deletion.before.clone(),
                        after: Some(Clip {
                            source_end_frame: restored.source_start_frame + 1,
                            ..restored.clone()
                        }),
                        positions: vec![],
                        text_source: deletion.text_source.and_then(|span| {
                            span.intersect(Range {
                                start: 0,
                                end: restored.source_start_frame,
                            })
                        }),
                        material: vec![Clip {
                            source_end_frame: restored.source_start_frame,
                            ..piece.clone()
                        }],
                    }),
                });
            }
            if restored.source_end_frame < piece.source_end_frame {
                remaining.push(EditTrace {
                    reason: reason.clone(),
                    frame: at + restored.source().len(),
                    kind: "delete".into(),
                    text: portion.right,
                    movement: None,
                    deletion: Some(Movement {
                        units: portion
                            .units
                            .iter()
                            .filter(|u| u.0 >= restored.source_end_frame)
                            .cloned()
                            .collect(),
                        id: format!("delete-{revision}-right"),
                        before: Some(Clip {
                            source_start_frame: restored.source_end_frame - 1,
                            ..restored.clone()
                        }),
                        after: deletion.after.clone(),
                        positions: vec![],
                        text_source: deletion.text_source.and_then(|span| {
                            span.intersect(Range {
                                start: restored.source_end_frame,
                                end: u64::MAX,
                            })
                        }),
                        material: vec![Clip {
                            source_start_frame: restored.source_end_frame,
                            ..piece.clone()
                        }],
                    }),
                });
            }
            *piece = restored;
        }
        if trace
            .reason
            .as_deref()
            .is_some_and(|r| r.starts_with("自动精剪 · "))
        {
            self.restored_fine.extend(deletion.material.iter().cloned());
        }
        self.place_restored(deletion, revision);
        // Remainders inherit the original cut's place in edit order. Later
        // neighbors can still be referenced by their sample anchors.
        self.edit_traces.splice(index..index, remaining);
        Ok(())
    }

    fn insert_restored(&mut self, at: u64, material: Vec<Clip>, revision: u64) {
        let mut ids = self
            .clips
            .iter()
            .map(|clip| clip.id.clone())
            .collect::<HashSet<_>>();
        let mut allowed = (0..).map(|index| format!("restore-{revision}-{index}"));
        let mut allocate = || allowed.by_ref().find(|id| ids.insert(id.clone())).unwrap();
        let mut origins = Vec::new();
        let cut = self
            .placed()
            .enumerate()
            .find_map(|(index, (_, span))| (at < span.end).then(|| (index, at - span.start)));
        let index = match cut {
            Some((index, 0)) => index,
            Some((index, offset)) => {
                let left = &mut self.clips[index];
                let mut right = left.clone();
                right.id = allocate();
                right.source_start_frame += offset;
                left.source_end_frame = right.source_start_frame;
                origins.push((right.id.clone(), left.id.clone()));
                self.clips.insert(index + 1, right);
                index + 1
            }
            None => self.clips.len(),
        };
        self.clips.splice(
            index..index,
            material.into_iter().map(|mut clip| {
                let root = std::mem::replace(&mut clip.id, allocate());
                origins.push((clip.id.clone(), root));
                clip
            }),
        );
        self.remember_origins(origins);
    }

    pub(super) fn restore_move(&mut self, id: &str, revision: u64) -> Result<()> {
        let missing = || Error::new("MOVE_NOT_FOUND", "找不到这条可恢复的移动记录。");
        let conflict = || {
            Error::new(
                "MOVE_RESTORE_CONFLICT",
                "原位或移动内容已再次编辑，无法安全放回。",
            )
        };
        let index = self
            .edit_traces
            .iter()
            .position(|trace: &EditTrace| {
                trace
                    .movement
                    .as_ref()
                    .is_some_and(|movement| movement.id == id)
            })
            .ok_or_else(missing)?;
        let movement = self.edit_traces[index].movement.as_ref().unwrap();
        let (origin, exact) = self.move_origin(movement);
        let before = origin.filter(|_| exact).ok_or_else(conflict)?;
        let range = self.moved_range(movement).ok_or_else(conflict)?;
        if (range.start + 1..range.end).contains(&before) {
            return Err(conflict());
        }
        self.move_range(range.start, range.end, before, revision, None, |_, _| {
            Ok(TraceText::default())
        })?;
        self.edit_traces.remove(index);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::timeline::EditCommand;

    #[test]
    fn cuts_in_the_same_transaction_have_distinct_restore_ids() {
        let mut seq = Sequence {
            clips: vec![Clip {
                id: "first".into(),
                source_id: "source".into(),
                source_start_frame: 0,
                source_end_frame: 1000,
                stream: None,
            }],
            ..Sequence::default()
        };
        for range in [Range { start: 10, end: 20 }, Range { start: 30, end: 40 }] {
            seq.edit(
                EditCommand::DeleteRanges {
                    ranges: vec![range],
                },
                7,
                |_, _| Ok(TraceText::default()),
            )
            .unwrap();
        }
        let id = seq.edit_traces[0].deletion.as_ref().unwrap().id.clone();
        assert_ne!(seq.edit_traces[1].deletion.as_ref().unwrap().id, id);
        seq.restore_delete(&id, 8, None).unwrap();
        assert_eq!(seq.frame_count(), 990);
        assert_eq!(seq.edit_traces.len(), 1);
    }
}

#[cfg(test)]
mod independent {
    use super::*;
    use crate::timeline::EditCommand;
    fn original() -> Sequence {
        Sequence {
            clips: vec![Clip {
                id: "root".into(),
                source_id: "audio".into(),
                stream: None,
                source_start_frame: 0,
                source_end_frame: 100,
            }],
            ..Default::default()
        }
    }
    fn cut(s: &mut Sequence, start: u64, end: u64, revision: u64) -> String {
        s.edit(
            EditCommand::DeleteRanges {
                ranges: vec![Range { start, end }],
            },
            revision,
            |_, _| {
                Ok(TraceText {
                    text: "删除".into(),
                    partial: false,
                    units: vec![],
                })
            },
        )
        .unwrap();
        s.edit_traces
            .last()
            .unwrap()
            .deletion
            .as_ref()
            .unwrap()
            .id
            .clone()
    }
    fn frames(s: &Sequence) -> Vec<u64> {
        s.clips
            .iter()
            .flat_map(|c| c.source_start_frame..c.source_end_frame)
            .collect()
    }
    #[test]
    fn indexed_points_match_individual_queries_after_restore_and_reordering() {
        let mut s = original();
        let id = cut(&mut s, 70, 80, 1);
        cut(&mut s, 40, 50, 2);
        cut(&mut s, 10, 20, 3);
        cut(&mut s, 0, 4, 4);
        let verify = |s: &Sequence| {
            let expected = s
                .edit_traces
                .iter()
                .map(|t| s.restore_point(t))
                .collect::<Vec<_>>();
            assert_eq!(s.restore_points(), expected);
            let views = s.projected_edit_traces();
            let sources = s.deletion_sources(&views);
            for id in views.iter().filter_map(|view| view.delete_id.as_deref()) {
                assert_eq!(sources.get(id).copied(), s.deletion_audio_source(id));
            }
        };
        verify(&s);
        s.restore_delete(&id, 5, None).unwrap();
        verify(&s);
        s.clips.reverse();
        verify(&s);
        s.clips[0].stream = Some(2);
        verify(&s);
        let index = restore::RestoreIndex::new(&s);
        for trace in &s.edit_traces {
            assert_eq!(index.point(trace), s.restore_point(trace));
        }
        s.clips.push(s.clips[1].clone());
        verify(&s);
    }

    #[test]
    fn restored_cleanup_remembers_only_the_original_occurrence() {
        let mut s = original();
        let root = s.clips[0].id.clone();
        let id = cut(&mut s, 10, 20, 1);
        s.explain_cleanup(0, &Default::default());
        s.restore_delete(&id, 2, None).unwrap();
        assert_eq!(s.restored_fine.len(), 1);
        let kept = &s.restored_fine[0];
        assert_eq!(kept.id, root);
        assert_eq!((kept.source_start_frame, kept.source_end_frame), (10, 20));
        assert_eq!(frames(&s), frames(&original()));
    }
    #[test]
    fn legacy_source_gap_recovers_misplaced_record_and_nested_audio() {
        let mut s = original();
        let first = cut(&mut s, 10, 20, 1);
        let second = cut(&mut s, 30, 40, 2);
        s.edit_traces[1].frame = 10;
        s.edit_traces[1].deletion.as_mut().unwrap().before = None;
        assert_eq!(s.cut_join_frame(&second), Some(30));
        assert_eq!(s.cut_join_frame(&first), Some(10));
        let mut nested = original();
        let inner = cut(&mut nested, 30, 40, 1);
        nested.edit_traces[0].kind = "delete_partial".into();
        let outer = cut(&mut nested, 20, 40, 2);
        let ids = vec![outer, inner];
        nested.restore_delete_group(&ids, 3).unwrap();
        assert_eq!(frames(&nested), frames(&original()));
    }
    #[test]
    fn either_neighbor_can_be_restored_first() {
        for left in [true, false] {
            let mut s = original();
            let a = cut(&mut s, 30, 50, 1);
            let b = if left {
                cut(&mut s, 20, 30, 2)
            } else {
                cut(&mut s, 30, 40, 2)
            };
            assert!(
                s.projected_edit_traces()
                    .iter()
                    .all(|t| t.can_restore == Some(true))
            );
            s.restore_delete(&a, 3, None).unwrap();
            let missing = if left { 20..30 } else { 50..60 };
            assert_eq!(
                frames(&s),
                (0..100)
                    .filter(|n| !missing.contains(n))
                    .collect::<Vec<_>>()
            );
            let after = s.clone();
            assert!(s.restore_delete(&a, 4, None).is_err());
            assert_eq!(after, s);
            s.restore_delete(&b, 5, None).unwrap();
            assert_eq!(frames(&s), frames(&original()));
        }
    }
    #[test]
    fn enclosing_cut_survives_inner_restore_and_reopen() {
        let mut s = original();
        let a = cut(&mut s, 30, 50, 1);
        let b = cut(&mut s, 20, 40, 2);
        s.restore_delete(&a, 3, None).unwrap();
        assert_eq!(
            frames(&s),
            (0..20).chain(30..50).chain(60..100).collect::<Vec<_>>()
        );
        let mut reopened: Sequence =
            serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        reopened.restore_delete(&b, 4, None).unwrap();
        assert_eq!(frames(&reopened), frames(&original()));
    }
    #[test]
    fn keep_later_move_and_partial_deletion() {
        let mut s = original();
        let a = cut(&mut s, 30, 50, 1);
        s.edit(
            EditCommand::MoveRange {
                start: 30,
                end: 40,
                before: 70,
            },
            2,
            |_, _| Ok(TraceText::default()),
        )
        .unwrap();
        let prior = frames(&s);
        s.restore_delete(
            &a,
            3,
            Some(RestorePortion {
                source: Range { start: 35, end: 40 },
                units: vec![],
                left: "左".into(),
                right: "右".into(),
            }),
        )
        .unwrap();
        assert_eq!(
            frames(&s)
                .into_iter()
                .filter(|n| !(35..40).contains(n))
                .collect::<Vec<_>>(),
            prior
        );
        assert_eq!(s.edit_traces.len(), 3);
        assert!(
            s.projected_edit_traces()
                .iter()
                .filter(|t| t.delete_id.is_some())
                .all(|t| t.can_restore == Some(true))
        );
    }

    #[test]
    fn partial_remainders_keep_their_place_among_later_cuts() {
        let mut s = original();
        let a = cut(&mut s, 30, 50, 1);
        let b = cut(&mut s, 20, 30, 2);
        s.restore_delete(
            &a,
            3,
            Some(RestorePortion {
                source: Range { start: 35, end: 40 },
                units: vec![],
                left: "左".into(),
                right: "右".into(),
            }),
        )
        .unwrap();
        let mut alternate = s.clone();
        alternate.restore_delete("delete-3-left", 4, None).unwrap();
        alternate.restore_delete(&b, 5, None).unwrap();
        assert_eq!(
            frames(&alternate),
            (0..40).chain(50..100).collect::<Vec<_>>()
        );
        s.restore_delete(&b, 4, None).unwrap();
        s.restore_delete("delete-3-left", 5, None).unwrap();
        s.restore_delete("delete-3-right", 6, None).unwrap();
        assert_eq!(frames(&s), frames(&original()));
    }

    #[test]
    fn refuses_duplicate_source_without_changing_the_sequence() {
        let mut s = original();
        let a = cut(&mut s, 30, 50, 1);
        s.clips = original().clips;
        let prior = s.clone();
        assert_eq!(s.projected_edit_traces()[0].can_restore, Some(false));
        assert_eq!(
            s.restore_delete(&a, 2, None).unwrap_err().code,
            "DELETE_RESTORE_CONFLICT"
        );
        assert_eq!(s, prior);
    }

    #[test]
    fn all_orders_of_adjacent_and_nested_cuts() {
        let mut s = original();
        let ids = [
            cut(&mut s, 30, 50, 1),
            cut(&mut s, 20, 30, 2),
            cut(&mut s, 20, 30, 3),
            cut(&mut s, 10, 30, 4),
        ];
        let removed = [
            (30..50).collect::<Vec<_>>(),
            (20..30).collect(),
            (50..60).collect(),
            (10..20).chain(60..70).collect(),
        ];
        for mut order in 0..24 {
            let mut seq = s.clone();
            let mut pending = vec![0, 1, 2, 3];
            while !pending.is_empty() {
                let i = order % pending.len();
                order /= pending.len();
                let index = pending.remove(i);
                seq.restore_delete(&ids[index], 10 + pending.len() as u64, None)
                    .unwrap();
                let expected = (0..100)
                    .filter(|n| !pending.iter().any(|&j| removed[j].contains(n)))
                    .collect::<Vec<_>>();
                assert_eq!(
                    frames(&seq),
                    expected,
                    "restoring {index}, left {pending:?}"
                );
            }
        }
    }
}
