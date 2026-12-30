//! Detection only. Every span is expressed in existing, indivisible word units.
use super::{Word, fine_edit::continuous};
use crate::wave::RATE;
use jieba_rs::Jieba;
use std::{collections::HashMap, sync::LazyLock};
static DICT: LazyLock<Jieba> = LazyLock::new(Jieba::new);

#[derive(Clone, Copy, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Strength {
    Conservative,
    #[default]
    Balanced,
    Aggressive,
}

pub(super) struct Hit {
    pub len: usize,
    pub kind: &'static str,
    pub reason: &'static str,
}
pub(super) struct Cleanup<'a> {
    words: &'a [Word],
    tokens: Vec<String>,
    level: Strength,
    pub keep: Vec<f32>,
    counts: HashMap<(&'a str, &'static str), usize>,
}
pub(super) const MODEL_MARKERS: [&str; 4] = ["就是", "然后", "那个", "这个"];
const MARKERS: [&str; 9] = [
    "就是说",
    "怎么说呢",
    "然后",
    "就是",
    "那个",
    "这个",
    "其实",
    "你知道",
    "对吧",
];
fn boundary(w: &Word) -> bool {
    w.text
        .ends_with(['，', '。', '！', '？', '；', ',', '!', '?'])
}
fn joined(a: &Word, b: &Word) -> bool {
    continuous(a, b)
        && !b.paragraph_start
        && a.start_frame < a.end_frame
        && b.start_frame < b.end_frame
        && b.start_frame - a.end_frame < RATE * 3 / 4
}
fn protected(s: &str) -> bool {
    s.chars()
        .any(|c| c.is_numeric() || "零一二三四五六七八九十百千万亿两不没未别无非".contains(c))
}
impl<'a> Cleanup<'a> {
    pub fn new(words: &'a [Word], level: Strength) -> Self {
        let tokens = words
            .iter()
            .map(|w| {
                w.text
                    .trim_matches(|c: char| !c.is_alphanumeric())
                    .to_string()
            })
            .collect();
        let mut engine = Self {
            words,
            tokens,
            level,
            keep: Vec::new(),
            counts: HashMap::new(),
        };
        for (i, w) in words.iter().enumerate() {
            if let Some((marker, _)) = engine.marker(i) {
                *engine.counts.entry((&w.source_id, marker)).or_default() += 1;
            }
        }
        engine
    }
    fn marker(&self, i: usize) -> Option<(&'static str, usize)> {
        let mut prefix = String::new();
        for j in i..(i + 4).min(self.tokens.len()) {
            let tok = &self.tokens[j];
            if tok.is_empty()
                || (j > i
                    && (!joined(&self.words[j - 1], &self.words[j])
                        || boundary(&self.words[j - 1])))
            {
                break;
            }
            prefix.push_str(tok);
            if !MARKERS.iter().any(|s| s.starts_with(&prefix)) {
                break;
            }
            if let Some(s) = MARKERS.iter().find(|&&s| s == prefix) {
                return Some((s, j - i + 1));
            }
        }
        None
    }
    pub fn at(&self, i: usize) -> Option<Hit> {
        let w = &self.words[i];
        if w.partial || w.start_frame >= w.end_frame || self.tokens[i].is_empty() {
            return None;
        }
        let mut end = i + 1;
        while end < self.words.len()
            && end < i + 48
            && !self.tokens[end].is_empty()
            && joined(&self.words[end - 1], &self.words[end])
        {
            end += 1
        }
        let t = &self.tokens[i..end];
        // AABB is a single expression even if the individual AA / BB
        // halves are absent from the dictionary.
        if t.len() >= 2
            && t[0] == t[1]
            && ((t.len() >= 4 && t[2] == t[3] && t[2] != t[0] && DICT.has_word(&t[..4].concat()))
                || (i >= 2
                    && self.tokens[i - 2] == self.tokens[i - 1]
                    && joined(&self.words[i - 1], w)
                    && DICT.has_word(&self.tokens[i - 2..i + 2].concat())))
        {
            return None;
        }
        let repeat = |len, reason| Hit {
            len,
            kind: "repeated_start",
            reason,
        };
        for n in (1..=(t.len() / 2).min(16)).rev() {
            if t[..n] != t[n..2 * n] {
                continue;
            }
            let phrase = t[..n].concat();
            let size = phrase.chars().count();
            if size > 24 || protected(&phrase) || (n > 1 && t[..n].iter().all(|v| v == &t[0])) {
                continue;
            }
            // A repeated full discourse phrase is stronger evidence than
            // a dictionary tag for the isolated phrase (e.g. 就是个).
            if size <= 4
                && !phrase.starts_with("就是")
                && (DICT.has_word(&phrase.repeat(2))
                    || matches!(
                        phrase.as_str(),
                        "嗯" | "好"
                            | "对"
                            | "是"
                            | "行"
                            | "啊"
                            | "哈"
                            | "哦"
                            | "非常"
                            | "特别"
                            | "真的"
                    )
                    || (size > 1
                        && DICT.tag(&phrase, false).iter().any(|p| {
                            p.word == phrase
                                && (matches!(p.tag, "nr" | "ns" | "a" | "m" | "t")
                                    || (p.tag.starts_with('v')
                                        && size == 2
                                        && i > 0
                                        && matches!(
                                            self.tokens[i - 1].as_str(),
                                            "想" | "先"
                                                | "帮"
                                                | "再"
                                                | "来"
                                                | "要"
                                                | "他"
                                                | "我"
                                                | "你"
                                        )))
                        })))
            {
                continue;
            }
            if size < 4
                && self.words[i..i + n].iter().any(boundary)
                && self.level == Strength::Conservative
            {
                continue;
            }
            let mut len = n;
            while len + 2 * n <= t.len() && t[..n] == t[len + n..len + 2 * n] {
                len += n
            }
            return Some(repeat(len, "连续重复，保留最后一次。"));
        }
        self.repair(i, t).or_else(|| self.filler(i))
    }
    // A restart must return to the same opening. Fuzzy matches also require a
    // break and a common prefix, not just similar words in nearby sentences.
    fn repair(&self, i: usize, t: &[String]) -> Option<Hit> {
        if self.level == Strength::Conservative || t.len() < 4 {
            return None;
        }
        let hit = |len| {
            Some(Hit {
                len,
                kind: "repeated_start",
                reason: "改口或重录，保留后一次表达。",
            })
        };
        if t[0] == t[2]
            && !protected(&t[..2].concat())
            && t[0].chars().count() == 1
            && !self.words[i..i + 2].iter().any(boundary)
        {
            // 发过 / 发表过. Both final units must be present in the repair.
            if t.len() >= 5
                && t[1] == t[4]
                && matches!(t[1].as_str(), "过" | "了" | "着")
                && DICT.has_word(&t[2..4].concat())
            {
                return hit(2);
            }
            // A clipped verb between two pronouns, preceded by a stutter.
            if i > 0
                && joined(&self.words[i - 1], &self.words[i])
                && self.tokens[i - 1] == t[0]
                && DICT.tag(&t[0], false).iter().any(|p| p.tag == "r")
                && DICT
                    .tag(&t[1], false)
                    .iter()
                    .any(|p| p.tag.starts_with('v'))
            {
                return hit(2);
            }
        }
        for n in 5..=20.min(t.len() / 2) {
            if t[0] != t[n]
                || t[1] != t[n + 1]
                || !boundary(&self.words[i + n - 1])
                || self.words[i..i + n - 1].iter().any(boundary)
            {
                continue;
            }
            let first = t[..n].concat();
            if protected(&first) || first.chars().count() < 6 {
                continue;
            }
            let threshold = if self.level == Strength::Aggressive {
                0.75
            } else {
                0.86
            };
            for size in n - 1..=(n + 1).min(t.len() - n) {
                let second = t[n..n + size].concat();
                if !protected(&second)
                    && strsim::normalized_levenshtein(&first, &second) >= threshold
                    && (second.ends_with(&t[n - 1]) || self.level == Strength::Aggressive)
                {
                    return hit(n);
                }
            }
        }
        None
    }
    // Ask the exact same decision tree whether it would consult the model.
    // Never reuse a decision, only skip windows with no possible consumer.
    pub(super) fn needs_scores(&self, i: usize) -> bool {
        let mut needed = false;
        self.filler_with(i, |_, _| {
            needed = true;
            false
        });
        needed
    }

    fn filler(&self, i: usize) -> Option<Hit> {
        self.filler_with(i, |len, limit| {
            self.keep
                .get(i..i + len)
                .is_some_and(|scores| scores.iter().all(|&p| p < limit))
        })
    }

    fn filler_with(&self, i: usize, accepts: impl FnOnce(usize, f32) -> bool) -> Option<Hit> {
        let w = &self.words[i];
        let left = i.checked_sub(1).map(|j| &self.words[j])?;
        let next = self.words.get(i + 1)?;
        if !continuous(left, w) || !continuous(w, next) || w.end_frame - w.start_frame > RATE {
            return None;
        }
        let edge = |a: &Word, b: &Word| {
            boundary(a) || b.start_frame.saturating_sub(a.end_frame) >= RATE / 6
        };
        let before = edge(left, w);
        let token = self.tokens[i].as_str();
        if matches!(token, "呃" | "唔" | "呃呃")
            || (token == "额"
                && (before || edge(w, next))
                && !DICT.has_word(&format!("{}额", self.tokens[i - 1]))
                && !DICT.has_word(&format!("额{}", self.tokens[i + 1])))
            || (self.level != Strength::Conservative
                && matches!(token, "嗯" | "呃嗯" | "呃啊")
                && !before
                && !matches!(self.tokens[i - 1].as_str(), "嗯" | "啊")
                && self.tokens[i + 1] != "嗯")
        {
            return Some(Hit {
                len: 1,
                kind: "filler",
                reason: "句中犹豫音。",
            });
        }
        if self.level == Strength::Conservative {
            return None;
        }
        let (marker, len) = self.marker(i)?;
        let after = self.words.get(i + len)?;
        let last = &self.words[i + len - 1];
        // Do not remove the prefix of an interrupted compound (就是个…).
        if !continuous(last, after) || (marker == "就是" && self.tokens[i + len] == "个") {
            return None;
        }
        let frequent = self.counts[&(w.source_id.as_str(), marker)] >= 3;
        let hesitation = matches!(self.tokens[i - 1].as_str(), "嗯" | "呃" | "唔" | "额");
        let after_edge = edge(last, after);
        if (marker == "就是" && hesitation && (frequent || self.level == Strength::Aggressive))
            || (self.level == Strength::Aggressive
                && frequent
                && before
                && marker == "就是"
                && !matches!(self.tokens[i - 1].as_str(), "这" | "那" | "也" | "可"))
            || (after_edge && before && (frequent || self.level == Strength::Aggressive))
            || (after_edge
                && frequent
                && self.level == Strength::Aggressive
                && !matches!(marker, "这个" | "那个"))
        {
            return Some(Hit {
                len,
                kind: "filler",
                reason: "停顿附近的口头表达，请核对语气。",
            });
        }
        let limit = if self.level == Strength::Aggressive {
            0.30
        } else {
            0.10
        };
        if MODEL_MARKERS.contains(&marker)
            && self.words[i..i + len]
                .iter()
                .all(|w| w.text.chars().filter(|c| c.is_alphanumeric()).count() == 1)
            && (marker == "就是" || marker == "然后" || after_edge || hesitation)
            && !matches!(
                self.tokens[i + len].as_str(),
                "时候" | "时间" | "颜色" | "月" | "年"
            )
            && !matches!(
                self.tokens[i - 1].as_str(),
                "不" | "这" | "那" | "也" | "可"
            )
            && accepts(len, limit)
        {
            return Some(Hit {
                len,
                kind: "filler",
                reason: "口癖模型检测到可能多余的连接词。",
            });
        }
        None
    }
}
