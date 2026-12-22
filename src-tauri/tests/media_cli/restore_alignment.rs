#[test]
fn restore_uses_saved_boundaries_after_transcript_replacement() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path();
    let path = root.join("partial-restore.podedit");
    let media = root.join("test.mkv");
    let input = root.join("edit.json");
    mix_fixture(&media);
    let run = |args: &[&str]| {
        let mut call = vec!["--project", path.to_str().unwrap()];
        call.extend_from_slice(args);
        let reply = cli(&call);
        assert_eq!(reply["ok"], true, "{args:?}: {reply}");
        reply["result"].clone()
    };
    run(&["project", "create"]);
    run(&["asset", "add", "--input", media.to_str().unwrap()]);
    std::fs::write(
        &input,
        r#"{"words":[
      {"id":"left","text":"甲","startUs":40000,"endUs":60000,"characterTimed":true},
      {"id":"inside","text":"乙。","startUs":60000,"endUs":80000,"characterTimed":true},
      {"id":"right","text":"丙","startUs":80000,"endUs":100000,"characterTimed":true}]}"#,
    )
    .unwrap();
    run(&[
        "track",
        "put-document",
        "--asset",
        "asset-1",
        "--stream",
        "0",
        "--input",
        input.to_str().unwrap(),
    ]);
    let edit = |json: Value| {
        let revision = run(&["timeline", "document"])["revision"].to_string();
        std::fs::write(&input, json.to_string()).unwrap();
        run(&[
            "timeline",
            "edit",
            "--base-revision",
            &revision,
            "--input",
            input.to_str().unwrap(),
        ]);
    };
    edit(serde_json::json!({"op":"delete_ranges","ranges":[{"start":1920,"end":4800}]}));
    let cut = run(&["timeline", "document"])["editTraces"][0]["deleteId"].clone();
    std::fs::write(
        &input,
        r#"{"words":[{"id":"other","text":"修改后的文稿","startUs":40000,"endUs":100000}]}"#,
    )
    .unwrap();
    run(&[
        "track",
        "put-document",
        "--asset",
        "asset-1",
        "--stream",
        "0",
        "--input",
        input.to_str().unwrap(),
    ]);
    edit(serde_json::json!({"op":"restore_delete","deleteId":cut,"selection":{"start":1,"end":2}}));
    let result = run(&["timeline", "document"]);
    let restored = &result["timeline"]["clips"][1];
    assert_eq!(restored["sourceStartFrame"], 2880);
    assert_eq!(restored["sourceEndFrame"], 3840);
    let left = &result["editTraces"][0];
    assert_eq!(left["text"], "甲");
    edit(
        serde_json::json!({"op":"restore_delete","deleteId":left["deleteId"],"selection":{"start":0,"end":1}}),
    );
    assert_eq!(
        run(&["timeline", "document"])["editTraces"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
#[test]
fn restore_refines_only_when_the_selected_text_needs_it() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path();
    let source = root.join("source.mkv");
    let project = root.join("project.sqlite");
    let subtitle = root.join("source.srt");
    let selection = root.join("selection.json");
    let adapter = root.join("adapter.py");
    let config = root.join("speech.json");
    let calls = root.join("calls.txt");
    let model_starts = root.join("model-starts.txt");
    mix_fixture(&source);
    std::fs::write(
        &subtitle,
        "1\n00:00:00,020 --> 00:00:00,240\n我也我也会。\n",
    )
    .unwrap();
    std::fs::write(&adapter, r#"
import json, sys, os
with open(os.environ["SPEECH_STARTS"], "a", encoding="utf-8") as starts: starts.write("start\n")
for line in sys.stdin:
    task = json.loads(line)
    with open(os.environ["SPEECH_CALLS"], "a", encoding="utf-8") as calls: calls.write("align\n")
    print(json.dumps({"items":[{"text":x,"startMs":i*40,"endMs":(i+1)*40} for i,x in enumerate(task["units"])]}), flush=True)
"#).unwrap();
    let profile = serde_json::json!({"program":"python3","args":["-u",adapter],"model":"fixture"});
    std::fs::write(
        &config,
        serde_json::json!({"align":profile,"transcribe":profile}).to_string(),
    )
    .unwrap();
    let run = |args: &[&str]| {
        let result = Command::new(env!("CARGO_BIN_EXE_podcastctl"))
            .args(["--project", project.to_str().unwrap()])
            .args(args)
            .env("PODCAST_SPEECH_CONFIG", &config)
            .env("SPEECH_CALLS", &calls)
            .env("SPEECH_STARTS", &model_starts)
            .output()
            .unwrap();
        serde_json::from_slice::<Value>(&result.stdout).unwrap()
    };
    let ok = |args: &[&str]| {
        let result = run(args);
        assert_eq!(result["ok"], true, "{args:?}: {result}");
        result["result"].clone()
    };
    ok(&["project", "create"]);
    ok(&["asset", "add", "--input", source.to_str().unwrap()]);
    ok(&[
        "track",
        "import-srt",
        "--asset",
        "asset-1",
        "--stream",
        "0",
        "--input",
        subtitle.to_str().unwrap(),
    ]);
    let file = selection.to_str().unwrap();
    let edit = |operation: Value| {
        std::fs::write(&selection, operation.to_string()).unwrap();
        ok(&[
            "timeline",
            "edit",
            "--base-revision",
            &ok(&["timeline", "document"])["revision"].to_string(),
            "--input",
            file,
        ])
    };
    edit(serde_json::json!({"op":"delete_ranges","ranges":[{"start":960,"end":11520}]}));
    let cut = ok(&["timeline", "document"])["editTraces"][0]["deleteId"].clone();
    assert!(!calls.exists());
    edit(serde_json::json!({"op":"restore_delete","deleteId":cut,"selection":{"start":2,"end":4}}));
    assert!(calls.exists());
    let result = ok(&["timeline", "document"]);
    assert_eq!(result["editTraces"][0]["text"], "我也");
    assert_eq!(result["editTraces"][1]["text"], "会。");
    std::fs::write(
        &selection,
        r#"{"words":[{"id":"replacement","text":"另一个版本","startUs":20000,"endUs":240000}]}"#,
    )
    .unwrap();
    ok(&[
        "track",
        "put-document",
        "--asset",
        "asset-1",
        "--stream",
        "0",
        "--input",
        file,
    ]);
    let remaining = &result["editTraces"][0];
    edit(
        serde_json::json!({"op":"restore_delete","deleteId":remaining["deleteId"],"selection":{"start":0,"end":1}}),
    );
    assert_eq!(ok(&["timeline", "document"])["editTraces"][0]["text"], "也");
}
