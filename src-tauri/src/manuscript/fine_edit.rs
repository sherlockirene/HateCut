//! Conservative candidates. Never split a timed unit or rewrite spoken text.
use super::{Anchor, Error, Manuscript, PatchOperation, Quote, ResolvedPatch, Result, Word, json};
use crate::{
    timeline::EditCommand,
    wave::{RATE, Range},
};

fn continuous(left: &Word, right: &Word) -> bool {
    !left.partial
        && !right.partial
        && left.clip_id == right.clip_id
        && left.source_id == right.source_id
        && left.end_frame <= right.start_frame
        && right.source_start_frame.checked_sub(left.source_end_frame)
            == Some(right.start_frame - left.end_frame)
}

impl Manuscript {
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

    fn anchor_for(&self, index: usize, n: usize) -> Option<Quote> {
        let words = &self.words[index..index + n];
        let text = |slice: &[Word]| slice.iter().map(|w| w.text.as_str()).collect::<String>();
        for radius in [0, 1, 3, 6] {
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

    pub(crate) fn fine_edit(
        &self,
        min_ms: u64,
        keep_ms: u64,
        mut quiet: impl FnMut(&str, u64, u64) -> Result<bool>,
    ) -> Result<Vec<(&'static str, PatchOperation)>> {
        let mut rows = Vec::new();
        let mut probes = 0;
        let mut skip = 0;
        for (i, w) in self.words.iter().enumerate() {
            if rows.len() >= 100 {
                break;
            }
            if w.partial || w.text.is_empty() || w.end_frame <= w.start_frame {
                continue;
            }
            let next = self.words.get(i + 1);
            if i >= skip {
                let filler = matches!(
                    w.text.trim_matches(['，', '。', '、']),
                    "呃" | "额" | "唔" | "呃呃"
                ) && w.end_frame - w.start_frame <= RATE
                    && i > 0
                    && next.is_some();
                let repeated = (1..=5).rev().find(|&n| {
                    let Some(pair) = self.words.get(i..i + 2 * n) else {
                        return false;
                    };
                    let phrase = pair[..n]
                        .iter()
                        .map(|p| p.text.as_str())
                        .collect::<String>();
                    (matches!(
                        phrase.as_str(),
                        "我" | "我们" | "我觉得" | "就是" | "然后" | "这个" | "那个" | "其实"
                    ) || (4..=12).contains(&phrase.chars().count()))
                        && pair[..n]
                            .iter()
                            .zip(&pair[n..])
                            .all(|(a, b)| a.text == b.text)
                        && pair.windows(2).all(|p| {
                            continuous(&p[0], &p[1]) && p[1].start_frame - p[0].end_frame < RATE / 2
                        })
                });
                if let Some(n) = repeated.or(filler.then_some(1))
                    && let Some(at) = self.anchor_for(i, n)
                    && self.words[..i]
                        .last()
                        .is_none_or(|prev| prev.end_frame <= w.start_frame)
                    && next.is_none_or(|after| after.start_frame >= w.end_frame)
                {
                    let (kind, reason) = if repeated.is_some() {
                        (
                            "repeated_start",
                            "连续重复，建议保留后一次；请核对是否刻意强调。",
                        )
                    } else {
                        ("filler", "短语气词，试听确认是否需要保留语气。")
                    };
                    rows.push((
                        kind,
                        PatchOperation::Delete {
                            at,
                            reason: Some(reason.into()),
                        },
                    ));
                    skip = i + n;
                    continue;
                }
            }
            let Some(right) = next else { continue };
            let gap = right.start_frame.saturating_sub(w.end_frame);
            if probes >= 100 || gap < min_ms * 48 || gap > 20 * RATE || !continuous(w, right) {
                continue;
            }
            let Some(at) = self.anchor_for(i, 2) else {
                continue;
            };
            let keep = keep_ms * 48;
            probes += 1;
            if quiet(
                &w.source_id,
                w.source_end_frame + keep / 2,
                right.source_start_frame - (keep - keep / 2),
            )? {
                rows.push((
                    "pause",
                    PatchOperation::Pause {
                        at,
                        gap,
                        keep,
                        reason: Some(format!(
                            "停顿 {} 毫秒，保留 {} 毫秒。请试听确认节奏。",
                            gap / 48,
                            keep_ms
                        )),
                    },
                ));
                skip = i + 2;
            }
        }
        Ok(rows)
    }
}
