#[test]
fn continuous_selection_owns_all_samples_across_quotes_and_restores() {
    let tmp = tempfile::tempdir().unwrap();
    let project = tmp.path().join("gaps.podedit");
    let input = tmp.path().join("input.json");
    let audio = tmp.path().join("original.wav");
    assert!(
        Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=15:sample_rate=48000"
            ])
            .arg(&audio)
            .status()
            .unwrap()
            .success()
    );
    let run = |args: &[&str]| {
        let mut command = vec!["--project", project.to_str().unwrap()];
        command.extend_from_slice(args);
        let reply = cli(&command);
        assert_eq!(reply["ok"], true, "{reply}");
        reply["result"].clone()
    };
    let write = |v: Value| std::fs::write(&input, v.to_string()).unwrap();
    let file = input.to_str().unwrap();
    run(&["project", "create"]);
    run(&["asset", "add", "--input", audio.to_str().unwrap()]);
    write(serde_json::json!({"words":[
        {"id":"a","text":"甲","startUs":1000000,"endUs":2000000},
        {"id":"b","text":"乙","startUs":2020000,"endUs":3000000},
        {"id":"c","text":"丙","startUs":11065000,"endUs":12000000}
    ]}));
    run(&[
        "track",
        "put-document",
        "--asset",
        "asset-1",
        "--stream",
        "0",
        "--input",
        file,
    ]);
    let doc = || run(&["timeline", "document"]);
    let undo = || {
        run(&[
            "edit",
            "undo",
            "--base-revision",
            &doc()["revision"].to_string(),
        ])
    };
    let edit = |v: Value| {
        write(v);
        run(&[
            "timeline",
            "edit",
            "--base-revision",
            &doc()["revision"].to_string(),
            "--input",
            file,
        ])
    };
    let check = |id: &Value| {
        write(serde_json::json!({"deleteId":id}));
        run(&[
            "timeline",
            "gap-review",
            "--base-revision",
            &doc()["revision"].to_string(),
            "--input",
            file,
        ])
    };
    let before_patch = doc();
    write(
        serde_json::json!({"baseRevision":before_patch["revision"],"baseChange":before_patch["change"],"operations":[
            {"op":"delete","at":{"quote":"丙"}},{"op":"delete","at":{"quote":"乙"}}
        ]}),
    );
    let plan = run(&["document", "patch", "--input", file]);
    assert_eq!(doc(), before_patch);
    run(&[
        "document",
        "patch",
        "--input",
        file,
        "--apply-plan",
        plan["plan"].as_str().unwrap(),
    ]);
    assert_eq!(doc()["timeline"]["sampleCount"], 720000 - (576000 - 96960));
    assert_eq!(doc()["words"][0]["text"], "甲");
    undo();
    let raw = serde_json::json!({"op":"delete_ranges","ranges":[
        {"start":48000,"end":96000},{"start":96960,"end":144000},{"start":531120,"end":576000}
    ]});
    edit(raw);
    let fragmented = doc();
    let id = &fragmented["editTraces"][1]["deleteId"];
    let review = check(id);
    assert_eq!(
        review["ranges"],
        serde_json::json!([{"start":48000,"end":48960},{"start":48960,"end":436080}])
    );
    assert_eq!(doc(), fragmented);
    let repair =
        serde_json::json!({"op":"repair_delete_gaps","deleteId":id,"ranges":review["ranges"]});
    let mut bad = repair.clone();
    bad["ranges"][0]["start"] = 0.into();
    write(bad);
    let apply = || {
        cli(&[
            "--project",
            project.to_str().unwrap(),
            "timeline",
            "edit",
            "--base-revision",
            &fragmented["revision"].to_string(),
            "--input",
            file,
        ])
    };
    assert_eq!(apply()["error"]["code"], "DELETE_GAPS_CHANGED");
    assert_eq!(doc(), fragmented);
    edit(repair.clone());
    let fixed = doc();
    assert_eq!(fixed["timeline"]["sampleCount"], 4 * 48000);
    assert_eq!(
        fixed["editTraces"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|t| t.get("cutJoin").is_some())
            .count(),
        1
    );
    for prior in fragmented["editTraces"].as_array().unwrap() {
        assert!(
            fixed["editTraces"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["deleteId"] == prior["deleteId"] && t["canRestore"] == true)
        );
    }
    assert_eq!(apply()["ok"], false);
    assert!(check(id)["ranges"].as_array().unwrap().is_empty());
    let order = fixed["editTraces"]
        .as_array()
        .unwrap()
        .iter()
        .find_map(|t| t.pointer("/cutJoin/order"))
        .unwrap();
    let group = serde_json::json!({"op":"restore_delete_group","deleteIds":order});
    let mut selected = serde_json::json!({"op":"restore_delete_selection","deleteIds":order});
    selected["selection"] = serde_json::json!({"start":0,"end":2});
    let preview = tmp.path().join("preview.wav");
    write(
        serde_json::json!({"deleteId":id,"deleteIds":order,"selection":selected["selection"],"range":{"start":0,"end":480000}}),
    );
    let rendered = run(&[
        "timeline",
        "deleted-audition",
        "--input",
        file,
        "--base-revision",
        &fixed["revision"].to_string(),
        "--output",
        preview.to_str().unwrap(),
    ]);
    assert_eq!(rendered["sampleCount"], 96000);
    assert_eq!(doc(), fixed);
    edit(selected.clone());
    let prefix = doc();
    assert_eq!(prefix["timeline"]["sampleCount"], 6 * 48000);
    assert_eq!(prefix["words"].as_array().unwrap().len(), 2);
    let exported = tmp.path().join("export.wav");
    let played = tmp.path().join("played.wav");
    run(&[
        "timeline",
        "export",
        "--base-revision",
        &prefix["revision"].to_string(),
        "--output",
        exported.to_str().unwrap(),
    ]);
    run(&[
        "timeline",
        "preview",
        "--base-revision",
        &prefix["revision"].to_string(),
        "--start-us",
        "1000000",
        "--end-us",
        "3000000",
        "--output",
        played.to_str().unwrap(),
    ]);
    let pcm = |file: &std::path::Path| {
        let bytes = std::fs::read(file).unwrap();
        let at = bytes.windows(4).position(|x| x == b"data").unwrap() + 8;
        bytes[at..].to_vec()
    };
    let samples = pcm(&preview);
    let bytes = pcm(&exported);
    assert!(
        pcm(&played) == samples,
        "timeline playback differs from restoration preview"
    );
    assert!(
        bytes[bytes.len() / 6..bytes.len() / 2] == samples,
        "export differs from restoration preview"
    );
    write(serde_json::json!({"quote":"甲乙"}));
    run(&["document", "delete-text", "--input", file, "--apply"]);
    let again = doc();
    assert_eq!(again["timeline"]["sampleCount"], 4 * 48000);
    assert_eq!(
        again["editTraces"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|t| t.get("cutJoin").is_some())
            .count(),
        1
    );
    undo();
    undo();
    selected["selection"]["end"] = 4.into();
    write(selected);
    assert_eq!(
        cli(&[
            "--project",
            project.to_str().unwrap(),
            "timeline",
            "edit",
            "--base-revision",
            &doc()["revision"].to_string(),
            "--input",
            file
        ])["error"]["code"],
        "DELETE_RESTORE_CONFLICT"
    );
    assert_eq!(doc()["editTraces"], fixed["editTraces"]);
    edit(group.clone());
    assert_eq!(doc()["timeline"]["sampleCount"], 15 * 48000);
    assert_eq!(doc()["words"].as_array().unwrap().len(), 3);
    undo();
    assert_eq!(doc()["editTraces"], fixed["editTraces"]);
    edit(serde_json::json!({"op":"restore_delete","deleteId":id}));
    let middle = doc();
    write(group);
    assert_eq!(
        cli(&[
            "--project",
            project.to_str().unwrap(),
            "timeline",
            "edit",
            "--base-revision",
            &middle["revision"].to_string(),
            "--input",
            file
        ])["error"]["code"],
        "DELETE_RESTORE_CONFLICT"
    );
    assert_eq!(doc(), middle);
    assert_eq!(middle["words"][0]["text"], "乙");
    let left_order = middle["editTraces"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t.pointer("/cutJoin/order"))
        .find(|g| g[0] == order[0])
        .unwrap();
    edit(
        serde_json::json!({"op":"restore_delete_selection","deleteIds":left_order,"selection":{"start":0,"end":1}}),
    );
    assert_eq!(doc()["timeline"]["sampleCount"], 6 * 48000);
    undo();
    assert_eq!(
        middle["editTraces"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|t| t.get("cutJoin").is_some())
            .count(),
        2
    );
    undo();
    undo();
    assert_eq!(doc()["editTraces"], fragmented["editTraces"]);
    edit(
        serde_json::json!({"op":"repair_delete_gaps","deleteId":id,"ranges":[review["ranges"][0]]}),
    );
    assert_eq!(
        doc()["timeline"]["sampleCount"],
        fragmented["timeline"]["sampleCount"].as_u64().unwrap() - 960
    );
    let more = check(id);
    assert_eq!(
        more["ranges"],
        serde_json::json!([{"start":48000,"end":435120}])
    );
    undo();
    undo();
    edit(
        serde_json::json!({"op":"delete_ranges","ranges":[{"start":48000,"end":96000},{"start":531120,"end":576000}]}),
    );
    assert!(
        check(&doc()["editTraces"][0]["deleteId"])["ranges"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    undo();
    for quotes in [["甲", "乙丙"], ["乙丙", "甲"]] {
        write(serde_json::json!({"deletions":[{"quote":quotes[0]},{"quote":quotes[1]}]}));
        run(&["document", "delete-text", "--input", file, "--apply"]);
        let batch = doc();
        assert_eq!(batch["timeline"]["sampleCount"], 4 * 48000);
        assert_eq!(batch["editTraces"].as_array().unwrap().len(), 1);
        assert_eq!(batch["editTraces"][0]["text"], "甲乙丙");
        undo();
    }
    write(serde_json::json!({"deletions":[{"quote":"丙"},{"quote":"甲"}]}));
    run(&["document", "delete-text", "--input", file, "--apply"]);
    assert_eq!(doc()["words"][0]["text"], "乙");
    assert_eq!(doc()["editTraces"].as_array().unwrap().len(), 2);
    undo();
    let store = podcast_desktop_lib::live::Store::open(&project).unwrap();
    let desktop = |indices: &[usize]| {
        let original = doc();
        let slices = indices
            .iter()
            .map(|&i| {
                let word = &original["words"][i];
                podcast_desktop_lib::live::TextDeleteSlice {
                    id: word["id"].as_str().unwrap().into(),
                    text: word["text"].as_str().unwrap().into(),
                    from: 0,
                    to: 1,
                    clip_id: None,
                    word_id: None,
                }
            })
            .collect();
        let plan = store.prepare_text_delete(slices).unwrap();
        store.apply_text_delete(plan, true).unwrap();
    };
    for quote in ["甲", "乙"] {
        write(serde_json::json!({"quote":quote}));
        run(&["document", "delete-text", "--input", file, "--apply"]);
    }
    let adjacent = doc();
    assert_eq!(adjacent["timeline"]["sampleCount"], 13 * 48000);
    assert_eq!(
        adjacent["editTraces"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|t| t.get("cutJoin").is_some())
            .count(),
        1
    );
    undo();
    undo();
    desktop(&[2, 0, 1]);
    assert_eq!(doc()["timeline"]["sampleCount"], 4 * 48000);
    undo();
    desktop(&[0, 2]);
    assert_eq!(doc()["words"][0]["text"], "乙");
    undo();
    for manual in [false, true] {
        if manual {
            desktop(&[0, 1, 2]);
        } else {
            write(serde_json::json!({"quote":"甲乙丙"}));
            run(&["document", "delete-text", "--input", file, "--apply"]);
        }
        let deleted = doc();
        assert_eq!(deleted["timeline"]["sampleCount"], 4 * 48000);
        assert_eq!(deleted["editTraces"].as_array().unwrap().len(), 1);
        let cut = &deleted["editTraces"][0];
        assert_eq!(cut["text"], "甲乙丙");
        assert_eq!(cut["audioFrames"], 11 * 48000);
        write(
            serde_json::json!({"op":"restore_delete","deleteId":cut["deleteId"],"selection":{"start":1,"end":2}}),
        );
        run(&[
            "timeline",
            "edit",
            "--base-revision",
            &deleted["revision"].to_string(),
            "--input",
            file,
        ]);
        let restored = doc();
        assert_eq!(restored["words"][0]["text"], "乙");
        assert_eq!(
            restored["editTraces"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|t| t.get("cutJoin").is_some())
                .count(),
            2
        );
        let left = restored["editTraces"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["text"] == "甲")
            .unwrap();
        edit(
            serde_json::json!({"op":"restore_delete","deleteId":left["deleteId"],"selection":{"start":0,"end":1}}),
        );
        let joined = doc();
        assert_eq!(joined["timeline"]["sampleCount"], 6 * 48000);
        assert_eq!(joined["editTraces"].as_array().unwrap().len(), 1);
        undo();
        undo();
        undo();
    }
}
