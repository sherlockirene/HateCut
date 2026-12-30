//! BERT token classification for Chinese discourse markers. Scores can add a
//! complete marker but never supply replacement text or an audio boundary.
use super::{Word, cleanup::Strength};
use crate::{
    live::{Error, Result},
    speech::Profiles,
};
use std::collections::HashMap;

pub(crate) struct Scores {
    pub hits: usize,
    pub misses: usize,
    pub state: &'static str,
    pub keep: Vec<f32>,
}
impl Scores {
    pub fn load(
        words: &[Word],
        level: Strength,
        profiles: Option<&Profiles>,
        enabled: bool,
    ) -> Self {
        Self::report(words, level, profiles, enabled, None, |_, _| Ok(()))
            .expect("no progress callback")
    }
    pub fn report(
        words: &[Word],
        level: Strength,
        profiles: Option<&Profiles>,
        enabled: bool,
        db: Option<&rusqlite::Connection>,
        mut tick: impl FnMut(usize, usize) -> Result<()>,
    ) -> Result<Self> {
        let off = |state| Self {
            hits: 0,
            misses: 0,
            state,
            keep: Vec::new(),
        };
        if !enabled {
            return Ok(off("off"));
        }
        if level == Strength::Conservative {
            return Ok(off("conservative"));
        }
        let Some(profiles) = profiles else {
            return Ok(off("unavailable"));
        };
        if !profiles.managed_native() {
            return Ok(off("unavailable"));
        }
        let mut cache = super::score_cache::Windows::load(db);
        Ok(match infer(words, level, profiles, &mut cache, &mut tick) {
            Ok(keep) => {
                if let Some(db) = db {
                    let _ = cache.save(db);
                }
                Self {
                    hits: cache.hits,
                    misses: cache.misses,
                    state: "active",
                    keep,
                }
            }
            Err(e) if e.code == "FINE_STOPPED" => return Err(e),
            Err(_) => off("unavailable"),
        })
    }
}
fn bad() -> Error {
    Error::new("CLEANUP_MODEL", "口癖模型或词表不可用。")
}
fn infer(
    words: &[Word],
    level: Strength,
    profiles: &Profiles,
    cache: &mut super::score_cache::Windows,
    tick: impl FnMut(usize, usize) -> Result<()>,
) -> Result<Vec<f32>> {
    let (_guard, dir) = crate::components::cleanup::acquire()?;
    let root: serde_json::Value = serde_json::from_reader(
        std::fs::File::open(dir.join("tokenizer.json")).map_err(|_| bad())?,
    )?;
    let vocab: HashMap<char, i64> = root["model"]["vocab"]
        .as_object()
        .ok_or_else(bad)?
        .iter()
        .filter_map(|(s, v)| {
            let mut chars = s.chars();
            let c = chars.next()?;
            (chars.next().is_none()).then_some((c, v.as_i64()?))
        })
        .collect();
    let mut worker = None;
    let engine = super::cleanup::Cleanup::new(words, level);
    score(
        words,
        &vocab,
        |i| engine.needs_scores(i),
        tick,
        |ids| {
            cache.predict(ids, || {
                if worker.is_none() {
                    worker = Some(profiles.cleanup_worker(&dir)?);
                }
                worker.as_mut().ok_or_else(bad)?.cleanup(ids)
            })
        },
    )
}

fn score(
    words: &[Word],
    vocab: &HashMap<char, i64>,
    eligible: impl Fn(usize) -> bool,
    tick: impl FnMut(usize, usize) -> Result<()>,
    run: impl FnMut(&[i64]) -> Result<Vec<f32>>,
) -> Result<Vec<f32>> {
    // Mark both words, including when a 128-word boundary bisects a marker.
    // Never shrink the context of a window we do send to ONNX.
    let mut relevant = vec![false; words.len()];
    let token = |w: &Word| {
        let mut chars = w.text.chars().filter(|c| c.is_alphanumeric());
        let c = chars.next()?;
        chars.next().is_none().then_some(c)
    };
    for (i, pair) in words.windows(2).enumerate() {
        if let (Some(a), Some(b)) = (token(&pair[0]), token(&pair[1]))
            && super::cleanup::MODEL_MARKERS
                .iter()
                .any(|m| m.chars().eq([a, b]))
            && pair.iter().all(|w| w.character_timed && !w.partial)
            && eligible(i)
        {
            relevant[i..=i + 1].fill(true);
        }
    }
    score_windows(words, vocab, tick, run, &relevant)
}
fn score_windows(
    words: &[Word],
    vocab: &HashMap<char, i64>,
    mut tick: impl FnMut(usize, usize) -> Result<()>,
    mut run: impl FnMut(&[i64]) -> Result<Vec<f32>>,
    relevant: &[bool],
) -> Result<Vec<f32>> {
    let mut keep = vec![1.; words.len()];
    let mut start = 0;
    while start < words.len() {
        tick(start, words.len())?;
        let mut ids = vec![101];
        let mut indices = Vec::new();
        let mut end = start;
        while end < words.len() && end - start < 128 {
            let w = &words[end];
            if end > start
                && (!super::fine_edit::continuous(&words[end - 1], w)
                    || w.start_frame - words[end - 1].end_frame > crate::wave::RATE * 2)
            {
                break;
            }
            let n = w.text.chars().count();
            if n > 32 {
                if end == start {
                    end += 1
                }
                break;
            }
            if ids.len() + n > 510 {
                break;
            }
            for ch in w.text.chars().filter(|c| !c.is_whitespace()) {
                let id = vocab.get(&ch).copied().unwrap_or(100);
                if w.character_timed && !w.partial && id != 100 && ch.is_alphanumeric() {
                    indices.push((end, ids.len()));
                }
                ids.push(id);
            }
            end += 1;
        }
        if ids.len() > 1 && relevant[start..end].contains(&true) {
            ids.push(102);
            let scores = run(&ids)?;
            if scores.len() != ids.len() {
                return Err(bad());
            }
            for (j, k) in indices {
                keep[j] = scores[k]
            }
        }
        start = end;
    }
    Ok(keep)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn skips_irrelevant_windows_but_keeps_both_sides_of_a_split_marker() {
        let words = super::super::cleanup_tests::words(&format!("{}就是啊", "啊".repeat(255)));
        let vocab = HashMap::from([('啊', 119), ('就', 120), ('是', 121)]);
        let mut calls = vec![];
        score(
            &words,
            &vocab,
            |_| true,
            |_, _| Ok(()),
            |ids| {
                calls.push(ids.len());
                Ok(vec![0.01; ids.len()])
            },
        )
        .unwrap();
        assert_eq!(calls, [130, 4]);
    }
    #[test]
    fn mapping_keeps_punctuation_and_never_crosses_clips() {
        let mut words = super::super::cleanup_tests::words("就是啊");
        words[1].text.push('，');
        words[2].clip_id = "other".into();
        let vocab = HashMap::from([('就', 120), ('是', 121), ('，', 122)]);
        let mut calls = vec![];
        let values = score_windows(
            &words,
            &vocab,
            |_, _| Ok(()),
            |ids| {
                calls.push(ids.to_vec());
                Ok(vec![0.02; ids.len()])
            },
            &[true; 3],
        )
        .unwrap();
        assert_eq!(calls, [vec![101, 120, 121, 122, 102], vec![101, 100, 102]]);
        assert_eq!(values, [0.02, 0.02, 1.0]);
        assert!(score(&words, &vocab, |_| true, |_, _| Ok(()), |_| Ok(vec![])).is_err());
    }
}
