//! A run is a continuous stretch of one source occurrence in the current
//! sequence. Its endpoints bound edits; physical clip splits do not.
use super::text_delete::audible_char;
use crate::{
    media::TrackDocument,
    timeline::{Clip, Sequence},
    wave::{self, Range},
};
use std::collections::BTreeMap;

pub(super) struct Run {
    pub clip: Clip,
    pub placed: Range,
    deleted_before: bool,
    deleted_after: bool,
}

pub(super) fn runs(sequence: &Sequence) -> BTreeMap<&str, Vec<Run>> {
    let views = sequence.projected_edit_traces();
    let sources = sequence.deletion_sources(&views);
    let joins: BTreeMap<_, _> = views
        .iter()
        .filter_map(|v| v.join_edges().map(|edges| (v.frame, edges)))
        .collect();
    let mut runs = BTreeMap::<&str, Vec<Run>>::new();
    for (clip, placed) in sequence.placed() {
        let root = sequence.root(clip);
        let entries = runs.entry(root).or_default();
        let touches = |id: &str, left: bool| {
            sources.get(id).is_some_and(|piece| {
                piece.id == root
                    && piece.source_id == clip.source_id
                    && piece.stream == clip.stream
                    && if left {
                        piece.source_end_frame == clip.source_start_frame
                    } else {
                        piece.source_start_frame == clip.source_end_frame
                    }
            })
        };
        let before = joins
            .get(&placed.start)
            .is_some_and(|(_, id)| touches(id, true));
        let after = joins
            .get(&placed.end)
            .is_some_and(|(id, _)| touches(id, false));
        if let Some(prior) = entries.last_mut()
            && prior.placed.end == placed.start
            && prior.clip.source_end_frame == clip.source_start_frame
            && prior.clip.source_id == clip.source_id
            && prior.clip.stream == clip.stream
            && !joins.contains_key(&placed.start)
        {
            prior.clip.source_end_frame = clip.source_end_frame;
            prior.placed.end = placed.end;
            prior.deleted_after = after;
        } else {
            entries.push(Run {
                clip: clip.clone(),
                placed,
                deleted_before: before,
                deleted_after: after,
            });
        }
    }
    runs
}

// A boundary only exists between opposite states. Outside a selected run
// leave the current state untouched unless we reach an existing opposite edge.
pub(super) fn owned_range(
    bounds: Range,
    selected: Range,
    join_left: bool,
    join_right: bool,
) -> Range {
    Range {
        start: if join_left {
            bounds.start
        } else {
            selected.start
        },
        end: if join_right { bounds.end } else { selected.end },
    }
}

impl Run {
    fn extend(&self, bounds: Range, span: Range, separated: impl Fn(u64, u64) -> bool) -> Range {
        owned_range(
            bounds,
            span,
            self.deleted_before && !separated(bounds.start, span.start),
            self.deleted_after && !separated(span.end, bounds.end),
        )
    }

    pub fn deletions(
        &self,
        doc: &TrackDocument,
        origin: i64,
        mut selected: Vec<Range>,
    ) -> Vec<Range> {
        let frame = |t: i64| wave::to_frame(t.saturating_sub(origin).max(0) as u64);
        // Only unselected text separates two selections. Audio content and
        // elapsed time never enter the decision.
        let separated = |a: u64, b: u64| {
            if a >= b {
                return false;
            }
            let i = doc.words.partition_point(|w| frame(w.end_us) <= a);
            doc.words[i..]
                .iter()
                .take_while(|w| frame(w.start_us) < b)
                .any(|w| w.text.chars().any(audible_char))
        };
        selected.sort_unstable_by_key(|r| r.start);
        let mut spans = Vec::<Range>::new();
        for next in selected {
            if let Some(last) = spans.last_mut()
                && !separated(last.end, next.start)
            {
                last.end = last.end.max(next.end);
            } else {
                spans.push(next);
            }
        }
        let bounds = Range {
            start: self.clip.source_start_frame,
            end: self.clip.source_end_frame,
        };
        let mut result = Vec::with_capacity(spans.len());
        for span in spans {
            let owned = self.extend(bounds, span, separated);
            let at = |f| self.placed.start + (f - bounds.start);
            result.push(Range {
                start: at(owned.start),
                end: at(owned.end),
            });
        }
        result
    }
}

// Patch coordinates are already in the edited clock. Use the same run
// ownership for each operation before calculating previews and change sets.
pub(super) fn patch_ranges(
    sequence: &Sequence,
    text: &crate::manuscript::Manuscript,
    cuts: &mut [Range],
) {
    let runs = runs(sequence);
    let ordered = runs
        .values()
        .flatten()
        .map(|run| (run.placed.start, run))
        .collect::<BTreeMap<_, _>>();
    for cut in cuts {
        if let Some((_, run)) = ordered.range(..=cut.start).next_back()
            && cut.end <= run.placed.end
        {
            *cut = run.extend(run.placed, *cut, |a, b| text.has_text_between(a, b));
        }
    }
}
