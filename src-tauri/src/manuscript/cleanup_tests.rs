use super::cleanup::{Cleanup, Strength};
use super::{Word, json};

fn words(s: &str) -> Vec<Word> {
    s.chars().enumerate().map(|(i,c)|{
 let a=i*7200;
 serde_json::from_value(json!({"id":i.to_string(),"wordId":i.to_string(),"clipId":"c","sourceId":"s","text":c.to_string(),"startFrame":a,"endFrame":a+7200,"sourceStartFrame":a,"sourceEndFrame":a+7200,"partial":false,"characterTimed":true,"paragraphStart":false})).unwrap()
 }).collect()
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
