use super::cli;
use podcast_desktop_lib::live::{Store, TextDeleteSlice};
use serde_json::{Value, json};
use std::process::Command;

struct Fixture {
    dir: tempfile::TempDir,
    store: Store,
}

impl Fixture {
    fn new() -> Self {
        Self::transcript("甲这乙丙", 1)
    }
    fn transcript(content: &str, seconds: usize) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("matrix.podedit");
        let audio = dir.path().join("source.wav");
        assert!(
            Command::new("ffmpeg")
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("sine=duration={seconds}:sample_rate=48000")
                ])
                .arg(&audio)
                .status()
                .unwrap()
                .success()
        );
        let run = |args: &[&str]| {
            let mut cmd = vec!["--project", path.to_str().unwrap()];
            cmd.extend_from_slice(args);
            let reply = cli(&cmd);
            assert_eq!(reply["ok"], true, "{reply}");
        };
        run(&["project", "create"]);
        run(&["asset", "add", "--input", audio.to_str().unwrap()]);
        let words: Vec<_> = content.chars().enumerate().map(|(i,c)| {
            let start = 100000 + 200000*i;
            json!({"id":format!("w{i}"),"text":c,"startUs":start,"endUs":start+100000,"characterTimed":true})
        }).collect();
        let file = dir.path().join("words.json");
        std::fs::write(&file, json!({"words":words}).to_string()).unwrap();
        run(&[
            "track",
            "put-document",
            "--asset",
            "asset-1",
            "--stream",
            "0",
            "--input",
            file.to_str().unwrap(),
        ]);
        Self {
            store: Store::open(&path).unwrap(),
            dir,
        }
    }
    fn doc(&self) -> Value {
        self.store.timeline_document().unwrap()
    }
    fn edit(&self, op: Value) {
        self.store
            .timeline_edit(
                self.doc()["revision"].as_u64().unwrap(),
                serde_json::from_value(op).unwrap(),
            )
            .unwrap();
    }
    fn undo(&self) {
        self.store
            .undo(self.doc()["revision"].as_u64().unwrap())
            .unwrap();
    }
    fn slice(&self, c: char) -> TextDeleteSlice {
        Self::word_slice(&self.doc(), c)
    }
    fn word_slice(doc: &Value, c: char) -> TextDeleteSlice {
        let w = doc["words"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w["text"] == c.to_string())
            .unwrap();
        TextDeleteSlice {
            id: w["id"].as_str().unwrap().into(),
            text: c.into(),
            from: 0,
            to: 1,
            clip_id: Some(w["clipId"].as_str().unwrap().into()),
            word_id: Some(w["wordId"].as_str().unwrap().into()),
        }
    }
    fn delete(&self, c: char) {
        let plan = self.store.prepare_text_delete(vec![self.slice(c)]).unwrap();
        self.store.apply_text_delete(plan, true).unwrap();
    }
}

// Ignore harmless physical splits. A changed sample, reordered clip, or tiny
// retained island must still fail, even if total duration happens to match.
fn spans(doc: &Value) -> Vec<(u64, u64)> {
    let mut out = Vec::<(u64, u64)>::new();
    let mut cursor = 0;
    for clip in doc["timeline"]["clips"].as_array().unwrap() {
        let a = clip["sourceStartFrame"].as_u64().unwrap();
        let b = clip["sourceEndFrame"].as_u64().unwrap();
        assert!(b > a);
        assert_eq!(clip["sourceId"], "asset-1");
        assert_eq!(clip["timelineStartFrame"], cursor);
        cursor += b - a;
        assert_eq!(clip["timelineEndFrame"], cursor);
        if let Some(prev) = out.last_mut().filter(|p| p.1 == a) {
            prev.1 = b;
        } else {
            out.push((a, b));
        }
    }
    assert_eq!(doc["timeline"]["sampleCount"], cursor);
    out
}
fn text(doc: &Value) -> String {
    doc["words"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["text"].as_str().unwrap())
        .collect()
}

#[test]
fn clipped_character_between_two_cuts_can_be_deleted_and_restored() {
    let f = Fixture::new();
    for (a, b) in [
        (19199, 19200),
        (14400, 14401),
        (15600, 18000),
        (14400, 18000),
        (15600, 19200),
    ] {
        f.edit(
            json!({"op":"delete_ranges","ranges":[{"start":4800,"end":a},{"start":b,"end":28800}]}),
        );
        let before = f.doc();
        assert_eq!(text(&before), "这丙");
        assert_eq!(spans(&before), [(0, 4800), (a, b), (28800, 48000)]);
        f.delete('这');
        let deleted = f.doc();
        assert_eq!(text(&deleted), "丙");
        assert_eq!(spans(&deleted), [(0, 4800), (28800, 48000)]);
        let traces = deleted["editTraces"].as_array().unwrap();
        let row = traces
            .iter()
            .find(|t| t["text"] == "这")
            .expect("retained character must remain selectable in the deletion");
        assert_eq!(row["audioFrames"], b - a);
        let ids = traces
            .iter()
            .find_map(|t| t.pointer("/cutJoin/order"))
            .unwrap();
        assert_eq!(ids.as_array().unwrap().len(), 3);
        f.edit(json!({"op":"restore_delete_selection","deleteIds":ids,"selection":{"start":1,"end":2}}));
        let restored = Store::open(&f.dir.path().join("matrix.podedit"))
            .unwrap()
            .timeline_document()
            .unwrap();
        assert_eq!(text(&restored), text(&before));
        assert_eq!(spans(&restored), spans(&before));
        f.undo();
        assert_eq!(spans(&f.doc()), spans(&deleted));
        f.undo();
        f.undo();
    }
}

// Independently model nine alternating sound slots (four words with gaps).
// A gap disappears exactly when both adjacent words have been deleted.
const LETTERS: [char; 4] = ['甲', '这', '乙', '丙'];
const STEP: u64 = 4800;
fn check_mask(doc: &Value, mask: usize, order: &[usize]) {
    let mut kept = Vec::new();
    let mut joins = Vec::new();
    let mut cursor = 0;
    let mut removed = 0;
    let mut expected = String::new();
    for (i, c) in LETTERS.iter().enumerate() {
        if mask & (1 << i) == 0 {
            expected.push(*c);
            continue;
        }
        let start = (2 * i as u64 + 1) * STEP;
        if i == 0 || mask & (1 << (i - 1)) == 0 {
            kept.push((cursor, start));
            joins.push(start - removed);
        } else {
            removed += STEP;
        }
        cursor = start + STEP;
        removed += STEP;
    }
    kept.push((cursor, 48000));
    assert_eq!(text(doc), expected, "{order:?}, {mask:b}");
    assert_eq!(spans(doc), kept, "{order:?}, {mask:b}");
    let rows = doc["editTraces"].as_array().unwrap();
    assert!(
        rows.iter().all(|r| r["canRestore"] == true),
        "{order:?} {mask:b} {rows:?}"
    );
    let mut actual: Vec<_> = rows
        .iter()
        .filter(|r| r.get("cutJoin").is_some())
        .map(|r| r["frame"].as_u64().unwrap())
        .collect();
    actual.sort_unstable();
    assert_eq!(actual, joins, "{order:?}, {mask:b}");
}
fn orders(prefix: &mut Vec<usize>, all: &mut Vec<Vec<usize>>) {
    if prefix.len() == 4 {
        all.push(prefix.clone());
        return;
    }
    for i in 0..4 {
        if !prefix.contains(&i) {
            prefix.push(i);
            orders(prefix, all);
            prefix.pop();
        }
    }
}

#[test]
fn every_delete_order_preserves_unselected_words_gaps_and_join_positions() {
    let f = Fixture::new();
    let mut all = Vec::new();
    orders(&mut vec![], &mut all);
    assert_eq!(all.len(), 24);
    for order in all {
        let mut mask = 0;
        for &i in &order {
            f.delete(LETTERS[i]);
            mask |= 1 << i;
            check_mask(&f.doc(), mask, &order);
        }
        let doc = f.doc();
        let ids = doc["editTraces"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|r| r.pointer("/cutJoin/order"))
            .unwrap();
        f.edit(json!({"op":"restore_delete_group","deleteIds":ids}));
        check_mask(&f.doc(), 0, &order);
        for _ in 0..5 {
            f.undo();
        }
        check_mask(&f.doc(), 0, &order);
    }
}

#[test]
fn restore_every_subrange_matches_selected_audio_across_operation_boundaries() {
    let f = Fixture::new();
    // All words in one action, then one action per word in both directions.
    for order in [vec![], vec![0, 1, 2, 3], vec![3, 2, 1, 0], vec![0, 3, 2, 1]] {
        if order.is_empty() {
            let selection = LETTERS.iter().map(|&c| f.slice(c)).collect();
            let plan = f.store.prepare_text_delete(selection).unwrap();
            f.store.apply_text_delete(plan, true).unwrap();
        } else {
            for &i in &order {
                f.delete(LETTERS[i]);
            }
        }
        let doc = f.doc();
        let row = doc["editTraces"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r.get("cutJoin").is_some())
            .unwrap();
        for from in 0..4 {
            for to in from + 1..=4 {
                let range = json!({"start":from,"end":to});
                let command = if order.is_empty() {
                    json!({"op":"restore_delete","deleteId":row["deleteId"],"selection":range})
                } else {
                    json!({"op":"restore_delete_selection","deleteIds":row["cutJoin"]["order"],"selection":range})
                };
                f.edit(command);
                let now = f.doc();
                assert_eq!(text(&now), LETTERS[from..to].iter().collect::<String>());
                let mut expected = vec![(0, STEP)];
                let a = (2 * from as u64 + 1) * STEP;
                let b = 2 * to as u64 * STEP;
                if from == 0 {
                    expected[0].1 = b;
                } else {
                    expected.push((a, b));
                }
                if to == 4 {
                    expected.last_mut().unwrap().1 = 48000;
                } else {
                    expected.push((8 * STEP, 48000));
                }
                assert_eq!(spans(&now), expected, "{order:?}, {from}..{to}");
                if !order.is_empty() {
                    let rows = now["editTraces"].as_array().unwrap();
                    for (i, id) in row["cutJoin"]["order"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .enumerate()
                    {
                        if !(from..to).contains(&i) {
                            assert!(
                                rows.iter()
                                    .any(|r| r["deleteId"] == *id && r["canRestore"] == true),
                                "lost unselected record {id} in {order:?}, {from}..{to}"
                            );
                        }
                    }
                }
                f.undo();
                check_mask(&f.doc(), 15, &order);
            }
        }
        for _ in 0..order.len().max(1) {
            f.undo();
        }
    }
}

#[test]
fn stale_fragment_plan_never_deletes_newly_restored_audio() {
    let f = Fixture::new();
    f.edit(json!({"op":"delete_ranges","ranges":[{"start":14400,"end":19199}]}));
    let plan = f.store.prepare_text_delete(vec![f.slice('这')]).unwrap();
    f.undo();
    let intact = f.doc();
    assert!(f.store.apply_text_delete(plan, true).is_err());
    assert_eq!(f.doc(), intact);
    f.store.redo(intact["revision"].as_u64().unwrap()).unwrap();
    assert_eq!(spans(&f.doc()), [(0, 14400), (19199, 48000)]);
}

// The oracle has no clips or deletion records. It only tracks whether each
// word is audible, plus the exact two sample boundaries of each silent run.
#[derive(Clone, Debug)]
struct Cut {
    lo: usize,
    hi: usize,
    start: u64,
    end: u64,
}

fn verify_history(doc: &Value, letters: &[char], cuts: &[Cut]) {
    let mut expected = String::new();
    let mut kept = Vec::new();
    let mut joins = Vec::new();
    let (mut first, mut frame, mut removed) = (0, 0, 0);
    for c in cuts {
        expected.extend(&letters[first..c.lo]);
        kept.push((frame, c.start));
        joins.push(c.start - removed);
        removed += c.end - c.start;
        first = c.hi;
        frame = c.end;
    }
    expected.extend(&letters[first..]);
    kept.push((frame, (letters.len() as u64 / 5 + 1) * 48000));
    assert_eq!(text(doc), expected);
    assert_eq!(spans(doc), kept);
    let mut actual = Vec::new();
    for row in doc["editTraces"].as_array().unwrap() {
        assert_eq!(row["canRestore"], true, "{row}");
        if row.get("cutJoin").is_some() {
            actual.push(row["frame"].as_u64().unwrap());
        }
    }
    actual.sort_unstable();
    assert_eq!(actual, joins);
}

#[test]
fn long_transcript_random_history() {
    for (seed, length, steps) in [(7321u64, 320, 80), (98731, 320, 80), (78109, 1200, 140)] {
        let mut state = seed;
        let mut pick = |n: usize| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state as usize % n
        };
        let letters: Vec<char> = (0..length)
            .map(|i| char::from_u32(0x4e00 + i).unwrap())
            .collect();
        let mut f = Fixture::transcript(&letters.iter().collect::<String>(), letters.len() / 5 + 1);
        let mut cuts = Vec::<Cut>::new();
        let mut past = Vec::new();
        let mut future = Vec::new();
        let mut counts = [0; 5];
        for step in 0..steps {
            let doc = f.doc();
            let revision = doc["revision"].as_u64().unwrap();
            let roll = pick(100);
            eprintln!("seed={seed} step={step} roll={roll} cuts={cuts:?}");
            if !future.is_empty() && roll < 55 {
                counts[4] += 1;
                f.store.redo(revision).unwrap();
                past.push(cuts);
                cuts = future.pop().unwrap();
            } else if !past.is_empty() && roll < 18 {
                counts[3] += 1;
                f.undo();
                future.push(cuts);
                cuts = past.pop().unwrap();
            } else {
                future.clear();
                past.push(cuts.clone());
                let all_deleted = cuts.len() == 1 && cuts[0].lo == 0 && cuts[0].hi == letters.len();
                if cuts.is_empty() || (roll < 52 && !all_deleted) {
                    counts[0] += 1;
                    let mut i = pick(letters.len());
                    if !cuts.is_empty() && pick(2) == 0 {
                        i = cuts[pick(cuts.len())].hi % letters.len();
                    }
                    while cuts.iter().any(|c| c.lo <= i && i < c.hi) {
                        i = (i + 1) % letters.len();
                    }
                    let limit = cuts
                        .iter()
                        .find(|c| c.lo > i)
                        .map_or(letters.len(), |c| c.lo);
                    let j = (i + 1 + pick(24)).min(limit);
                    let slices = letters[i..j]
                        .iter()
                        .map(|&c| Fixture::word_slice(&doc, c))
                        .collect();
                    let plan = f.store.prepare_text_delete(slices).unwrap();
                    f.store.apply_text_delete(plan, false).unwrap();
                    let mut merged = Cut {
                        lo: i,
                        hi: j,
                        start: (2 * i + 1) as u64 * STEP,
                        end: 2 * j as u64 * STEP,
                    };
                    cuts.retain(|c| {
                        if c.hi == i {
                            merged.lo = c.lo;
                            merged.start = c.start;
                            false
                        } else if c.lo == j {
                            merged.hi = c.hi;
                            merged.end = c.end;
                            false
                        } else {
                            true
                        }
                    });
                    cuts.push(merged);
                } else {
                    let index = pick(cuts.len());
                    let at = cuts[index].start
                        - cuts[..index].iter().map(|c| c.end - c.start).sum::<u64>();
                    let cut = cuts.remove(index);
                    let join = doc["editTraces"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|r| r["frame"] == at && r.get("cutJoin").is_some())
                        .unwrap();
                    let ids = join["cutJoin"]["order"]
                        .as_array()
                        .cloned()
                        .unwrap_or_else(|| vec![join["deleteId"].clone()]);
                    if roll < 82 {
                        counts[1] += 1;
                        let i = cut.lo + pick(cut.hi - cut.lo);
                        let j = i + 1 + pick(cut.hi - i);
                        let range = json!({"start":i-cut.lo,"end":j-cut.lo});
                        f.edit(if ids.len()==1 {
                            json!({"op":"restore_delete","deleteId":ids[0],"selection":range})
                        } else {
                            json!({"op":"restore_delete_selection","deleteIds":ids,"selection":range})
                        });
                        if i > cut.lo {
                            cuts.push(Cut {
                                hi: i,
                                end: (2 * i + 1) as u64 * STEP,
                                ..cut
                            });
                        }
                        if j < cut.hi {
                            cuts.push(Cut {
                                lo: j,
                                start: 2 * j as u64 * STEP,
                                ..cut
                            });
                        }
                    } else {
                        counts[2] += 1;
                        let left = pick(2) == 0;
                        let id = if left { ids.first() } else { ids.last() }.unwrap();
                        let side = if left { "left" } else { "right" };
                        let target = json!({"kind":"endpoint","deleteId":id,"edge":side});
                        let plan = f
                            .store
                            .cut_audio_plan(revision, serde_json::from_value(target).unwrap())
                            .unwrap();
                        let mut range = serde_json::to_value(&plan).unwrap()["original"].clone();
                        let mut changed = cut;
                        let offset = 1 + pick(STEP as usize - 1) as u64;
                        if left {
                            changed.start = 2 * changed.lo as u64 * STEP + offset;
                            range["start"] = changed.start.into();
                        } else {
                            changed.end = 2 * changed.hi as u64 * STEP + offset;
                            range["end"] = changed.end.into();
                        }
                        f.edit(json!({"op":"edit_cut_audio","action":"adjust","plan":plan,"range":range}));
                        cuts.push(changed);
                    }
                }
                cuts.sort_by_key(|c| c.lo);
            }
            if step % 20 == 19 {
                f.store = Store::open(&f.dir.path().join("matrix.podedit")).unwrap();
            }
            verify_history(&f.doc(), &letters, &cuts);
            if future.is_empty() && step % 10 == 9 {
                let now = f.doc();
                let unchanged = f.store.redo(now["revision"].as_u64().unwrap()).unwrap();
                assert_eq!(unchanged.revision, now["revision"]);
                assert_eq!(f.doc(), now);
            }
        }
        assert!(counts.iter().all(|&n| n > 0), "{counts:?}");
    }
}

#[test]
fn cli_redo_cannot_replace_a_new_cut_after_desktop_undo() {
    let f = Fixture::new();
    f.delete('这');
    f.undo();
    f.edit(json!({"op":"delete_ranges","ranges":[{"start":14400,"end":28800}]}));
    let before = f.doc();
    assert_eq!(text(&before), "甲丙");
    let result = f.store.redo(before["revision"].as_u64().unwrap());
    assert_eq!(result.unwrap_err().code, "UNDO_CONFLICT");
    let path = f.dir.path().join("matrix.podedit");
    let reply = cli(&[
        "--project",
        path.to_str().unwrap(),
        "edit",
        "redo",
        "--base-revision",
        &before["revision"].to_string(),
    ]);
    assert_eq!(reply["error"]["code"], "UNDO_CONFLICT", "{reply}");
    assert_eq!(f.doc(), before);
}
