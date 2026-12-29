//! Conservative candidates. Never split a timed unit or rewrite spoken text.
use super::{Anchor, Error, Manuscript, PatchOperation, Quote, ResolvedPatch, Result, Word, json};
use crate::{
    timeline::EditCommand,
    wave::{RATE, Range},
};

pub(super) fn continuous(left: &Word, right: &Word) -> bool {
    !left.partial
        && !right.partial
        && left.clip_id == right.clip_id
        && left.source_id == right.source_id
        && left.end_frame <= right.start_frame
        && right.source_start_frame.checked_sub(left.source_end_frame)
            == Some(right.start_frame - left.end_frame)
}

impl Manuscript {
    pub(crate) fn filler_pair(&self, op: &PatchOperation) -> Option<(&Word, &Word)> {
        let PatchOperation::Delete { at, .. } = op else {
            return None;
        };
        let [word] = self.suggestion_words(at).ok()? else {
            return None;
        };
        let i = self.words.iter().position(|v| v.id == word.id)?;
        Some((word, self.delayed_neighbor(i)?))
    }
    pub(crate) fn pause_patch(&self, at: &Quote, gap: u64, keep: u64) -> Result<ResolvedPatch> {
        let invalid = || Error::new("STALE_TEXT_RANGE", "停顿两侧的原话或时长已变化。");
        let [left, right] = self.suggestion_words(at)? else {
            return Err(invalid());
        };
        if !continuous(left, right)
            || right.start_frame - left.end_frame != gap
            || keep < RATE / 4
            || keep >= gap
        {
            return Err(invalid());
        }
        let start = left.end_frame + keep / 2;
        let end = right.start_frame - (keep - keep / 2);
        Ok(ResolvedPatch {
            command: EditCommand::DeleteRanges {
                ranges: vec![Range { start, end }],
            },
            before_frame: start,
            after_frame: start,
            change: json!({"op":"pause","original":format!("{} … {}",left.text,right.text),"keepMs":keep/48}),
        })
    }

    pub(crate) fn relocated_quote(&self, first: &str, len: usize) -> Option<Quote> {
        let i = self.words.iter().position(|w| w.id == first)?;
        self.words.get(i..i + len)?;
        self.anchor_for(i, len)
    }

    fn anchor_for(&self, index: usize, n: usize) -> Option<Quote> {
        let words = &self.words[index..index + n];
        let text = |slice: &[Word]| slice.iter().map(|w| w.text.as_str()).collect::<String>();
        for radius in [0, 1, 3, 6, 12, 24] {
            let quote = Quote::Exact(Anchor {
                paragraph: None,
                quote: text(words),
                preceded_by: text(&self.words[index.saturating_sub(radius)..index]),
                followed_by: text(
                    &self.words[index + n..(index + n + radius).min(self.words.len())],
                ),
            });
            if self
                .suggestion_words(&quote)
                .is_ok_and(|w| w[0].id == words[0].id)
            {
                return Some(quote);
            }
        }
        None
    }

    pub(crate) fn cleanup_scores_progress(
        &self,
        level: super::Strength,
        profiles: Option<&crate::speech::Profiles>,
        enabled: bool,
        tick: impl FnMut(usize, usize) -> Result<()>,
    ) -> Result<(&'static str, Vec<f32>)> {
        let scores =
            super::cleanup_model::Scores::report(&self.words, level, profiles, enabled, tick)?;
        Ok((scores.state, scores.keep))
    }
    pub(crate) fn cleanup_scores(
        &self,
        level: super::Strength,
        profiles: Option<&crate::speech::Profiles>,
        enabled: bool,
    ) -> (&'static str, Vec<f32>) {
        let scores = super::cleanup_model::Scores::load(&self.words, level, profiles, enabled);
        (scores.state, scores.keep)
    }

    // Both review and direct edit use the same recognizer. A direct edit already
    // owns a versioned projection and needs no text search to identify a word.
    pub(crate) fn scan_cleanup(
        &self,
        min_ms: u64,
        level: super::Strength,
        scores: Vec<f32>,
        mut tick: impl FnMut(usize, usize) -> Result<()>,
        mut candidate: impl FnMut(&[Word], usize, &'static str, &'static str) -> Result<bool>,
    ) -> Result<()> {
        let mut engine = super::cleanup::Cleanup::new(&self.words, level);
        engine.keep = scores;
        let mut skip = 0;
        for (i, w) in self.words.iter().enumerate() {
            if i % 128 == 0 {
                tick(i, self.words.len())?;
            }
            if w.partial || w.text.is_empty() || w.end_frame <= w.start_frame {
                continue;
            }
            if i >= skip
                && let Some(super::cleanup::Hit {
                    len: n,
                    kind,
                    reason,
                }) = engine.at(i)
                && self.words[..i]
                    .last()
                    .is_none_or(|p| p.end_frame <= w.start_frame)
                && self
                    .words
                    .get(i + n)
                    .is_none_or(|p| p.start_frame >= self.words[i + n - 1].end_frame)
                && candidate(&self.words[i..i + n], i, kind, reason)?
            {
                skip = i + n;
                continue;
            }
            let Some(right) = self.words.get(i + 1) else {
                continue;
            };
            let gap = right.start_frame.saturating_sub(w.end_frame);
            if gap >= min_ms * 48
                && gap <= 20 * RATE
                && continuous(w, right)
                && candidate(&self.words[i..i + 2], i, "pause", "缩短停顿")?
            {
                skip = i + 2
            }
        }
        tick(self.words.len(), self.words.len())
    }

    pub(crate) fn untimed_count(&self) -> usize {
        self.words.iter().filter(|w| !w.character_timed).count()
    }
    pub(crate) fn protected_ids(&self) -> std::collections::HashSet<&str> {
        self.marks
            .iter()
            .filter(|m| m.kind == "keep")
            .flat_map(|m| m.anchor.ids.iter().map(String::as_str))
            .collect()
    }
    pub(crate) fn delayed_neighbor(&self, i: usize) -> Option<&Word> {
        let word = &self.words[i];
        let next = self.words.get(i + 1)?;
        (word.text.trim_matches(|c: char| !c.is_alphanumeric()) == "呃"
            && word.character_timed
            && next.character_timed
            && continuous(word, next)
            && (250 * 48..=900 * 48).contains(&(next.start_frame - word.end_frame)))
        .then_some(next)
    }

    pub(crate) fn fine_edit(
        &self,
        min_ms: u64,
        keep_ms: u64,
        level: super::Strength,
        keep_scores: Vec<f32>,
        mut quiet: impl FnMut(&Word, &Word, u64) -> Result<Option<u64>>,
    ) -> Result<Vec<(&'static str, PatchOperation)>> {
        let mut rows = Vec::new();
        self.scan_cleanup(
            min_ms,
            level,
            keep_scores,
            |_, _| Ok(()),
            |words, i, kind, reason| {
                let Some(at) = self.anchor_for(i, words.len()) else {
                    return Ok(false);
                };
                let operation = if kind == "pause" {
                    let gap = words[1].start_frame - words[0].end_frame;
                    let Some(keep) = quiet(&words[0], &words[1], keep_ms * 48)? else {
                        return Ok(false);
                    };
                    PatchOperation::Pause {
                        at,
                        gap,
                        keep,
                        reason: Some(format!(
                            "停顿 {} 毫秒，保留 {} 毫秒。请试听确认节奏。",
                            gap / 48,
                            keep.div_ceil(48)
                        )),
                    }
                } else {
                    PatchOperation::Delete {
                        at,
                        reason: Some(reason.into()),
                    }
                };
                rows.push((kind, operation));
                Ok(true)
            },
        )?;
        Ok(rows)
    }
}
