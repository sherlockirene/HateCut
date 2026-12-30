use super::cleanup::{Cleanup, Strength};
use super::{Word, json};

pub(super) fn words(s: &str) -> Vec<Word> {
    s.chars()
        .enumerate()
        .map(|(i, c)| {
            let a = i * 7200;
            serde_json::from_value(json!({
                "id":i.to_string(),"wordId":i.to_string(),"clipId":"c","sourceId":"s",
                "text":c.to_string(),"startFrame":a,"endFrame":a+7200,
                "sourceStartFrame":a,"sourceEndFrame":a+7200,
                "partial":false,"characterTimed":true,"paragraphStart":false
            }))
            .unwrap()
        })
        .collect()
}
fn edit(w: &[Word], level: Strength) -> String {
    let engine = Cleanup::new(w, level);
    let mut i = 0;
    let mut text = String::new();
    while i < w.len() {
        if let Some(hit) = engine.at(i) {
            i += hit.len;
        } else {
            text.push_str(&w[i].text);
            i += 1
        }
    }
    text
}
#[test]
fn repeated_words_and_repairs() {
    for (before, after) in [
        ("我我我觉得这这这个很好", "我觉得这个很好"),
        ("之前发过发表过论文", "之前发表过论文"),
        ("他参了参加了活动", "他参加了活动"),
        ("你你发你到这个地方", "你到这个地方"),
        ("他对我我我失望", "他对我失望"),
        ("还还有这种这种感觉", "还有这种感觉"),
        ("我妈妈上上周特别特别忙", "我妈妈上上周特别特别忙"),
        ("看看爸爸谢谢大家", "看看爸爸谢谢大家"),
        ("不不不是我", "不不不是我"),
        ("一周一周过去", "一周一周过去"),
        ("我喜欢那个颜色", "我喜欢那个颜色"),
        ("你呃之前说", "你之前说"),
        ("这个金额很大", "这个金额很大"),
    ] {
        assert_eq!(edit(&words(before), Strength::Balanced), after, "{before}");
    }
}
#[test]
fn context_and_boundaries() {
    let mut w = words("我我想说");
    w[1].clip_id = "next".into();
    assert_eq!(edit(&w, Strength::Aggressive), "我我想说");
    w[1].clip_id = "c".into();
    w[1].partial = true;
    assert_eq!(edit(&w, Strength::Balanced), "我我想说");
    let mut w = words("他就是喜欢那个颜色");
    w[1].text = "就".into();
    w[2].text = "是，".into();
    w[0].text = "他，".into();
    assert_eq!(edit(&w, Strength::Conservative), "他，就是，喜欢那个颜色");
    assert_eq!(edit(&w, Strength::Aggressive), "他，喜欢那个颜色");
}

#[test]
fn restarts_and_habits() {
    let mut w = words("我们今天要介绍的是我们今天主要介绍的是播客");
    w[8].text.push('，');
    assert_eq!(edit(&w, Strength::Balanced), "我们今天主要介绍的是播客");
    let mut w = words("他就是喜欢她就是喜欢你就是喜欢");
    for i in [0, 2, 5, 7, 10, 12] {
        w[i].text.push('，')
    }
    assert_eq!(edit(&w, Strength::Balanced), "他，喜欢她，喜欢你，喜欢");
    w[11].source_id = "other".into();
    assert_eq!(
        edit(&w, Strength::Balanced),
        "他，就是，喜欢她，就是，喜欢你，就是，喜欢"
    );
}

#[test]
#[ignore = "Requires an external, local array of word arrays. No project writes."]
fn local_corpus() {
    let bytes = std::fs::read(std::env::var("HC_WORDS").unwrap()).unwrap();
    let batches: Vec<Vec<serde_json::Value>> = serde_json::from_slice(&bytes).unwrap();
    let mut results = Vec::new();
    for batch in batches {
        let mut w = words(&"字".repeat(batch.len()));
        for (unit, row) in w.iter_mut().zip(batch) {
            unit.text = row["text"].as_str().unwrap().into();
            unit.start_frame = row["startUs"].as_u64().unwrap() * 48 / 1000;
            unit.end_frame = row["endUs"].as_u64().unwrap() * 48 / 1000;
            unit.source_start_frame = unit.start_frame;
            unit.source_end_frame = unit.end_frame;
        }
        let mut modes = Vec::new();
        for level in [
            Strength::Conservative,
            Strength::Balanced,
            Strength::Aggressive,
        ] {
            let engine = Cleanup::new(&w, level);
            let mut spans = vec![];
            let mut i = 0;
            while i < w.len() {
                if let Some(hit) = engine.at(i) {
                    spans.push((i, i + hit.len, hit.kind));
                    i += hit.len
                } else {
                    i += 1
                }
            }
            modes.push(spans);
        }
        results.push(modes)
    }
    std::fs::write(
        std::env::var("HC_RESULTS").unwrap(),
        serde_json::to_vec(&results).unwrap(),
    )
    .unwrap();
}

#[test]
fn reduplication_and_hesitation() {
    for s in ["的的确确是", "清清楚楚", "我想分析分析问题", "先讨论讨论吧"] {
        assert_eq!(edit(&words(s), Strength::Balanced), s);
    }
    let mut w = words("我想嗯就是讲故事");
    w[2].text.push('，');
    assert_eq!(edit(&w, Strength::Aggressive), "我想讲故事");
}

#[test]
fn compound_restarts_are_not_two_separate_fillers() {
    let mut w = words("我想就是个就是个问题");
    w[1].text.push('，');
    assert_eq!(edit(&w, Strength::Aggressive), "我想，就是个问题");
}

#[test]
fn model_only_supplements_complete_markers() {
    let w = words("我觉得就是可以了");
    let mut engine = Cleanup::new(&w, Strength::Balanced);
    assert!(engine.at(3).is_none());
    engine.keep = vec![0.01; w.len()];
    assert_eq!(engine.at(3).unwrap().len, 2);
    assert!(engine.at(1).is_none());
    engine.keep[4] = 0.9;
    assert!(engine.at(3).is_none());
    let w = words("我在那个时候");
    let mut engine = Cleanup::new(&w, Strength::Aggressive);
    engine.keep = vec![0.01; w.len()];
    assert!(engine.at(2).is_none());
}

#[test]
#[ignore = "Requires a locally installed native worker and optional component"]
fn compare_cleanup_model() {
    let file = std::fs::read(std::env::var("HC_WORDS").unwrap()).unwrap();
    let batches: Vec<Vec<serde_json::Value>> = serde_json::from_slice(&file).unwrap();
    let profiles = crate::speech::Profiles::load().unwrap();
    let mut result = Vec::new();
    for batch in batches {
        let mut w = words(&"字".repeat(batch.len()));
        for (unit, row) in w.iter_mut().zip(batch) {
            unit.text = row["text"].as_str().unwrap().into();
            unit.character_timed = row["characterTimed"].as_bool().unwrap_or(false);
            unit.start_frame = row["startUs"].as_u64().unwrap() * 48 / 1000;
            unit.end_frame = row["endUs"].as_u64().unwrap() * 48 / 1000;
            unit.source_start_frame = unit.start_frame;
            unit.source_end_frame = unit.end_frame;
        }
        let scores =
            super::cleanup_model::Scores::load(&w, Strength::Balanced, Some(&profiles), true);
        assert_eq!(scores.state, "active");
        let mut modes = Vec::new();
        for level in [Strength::Balanced, Strength::Aggressive] {
            for enhanced in [false, true] {
                let mut engine = Cleanup::new(&w, level);
                if enhanced {
                    engine.keep.clone_from(&scores.keep)
                }
                let mut i = 0;
                let mut spans = Vec::new();
                while i < w.len() {
                    if let Some(hit) = engine.at(i) {
                        spans.push((i, i + hit.len, hit.kind, hit.reason.starts_with("口癖模型")));
                        i += hit.len
                    } else {
                        i += 1
                    }
                }
                modes.push(spans);
            }
        }
        result.push(modes);
    }
    std::fs::write(
        std::env::var("HC_RESULTS").unwrap(),
        serde_json::to_vec(&result).unwrap(),
    )
    .unwrap()
}

#[test]
fn model_only_sees_markers_that_can_change_the_decision() {
    let input = words("我不是这个时候然后我们就是个例子");
    let engine = Cleanup::new(&input, Strength::Balanced);
    assert!(!engine.needs_scores(3));
    assert!(engine.needs_scores(7));
    assert!(!engine.needs_scores(11));
}
