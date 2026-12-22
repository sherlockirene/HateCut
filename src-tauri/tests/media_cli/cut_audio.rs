#[test]
fn short_original_cut_is_manual_bounded_versioned_and_undoable() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let path = root.join("short-cut.podedit");
    let audio = root.join("sample.mkv");
    let input = root.join("selection.json");
    mix_fixture(&audio);
    let call = |args: &[&str]| {
        let mut command = vec!["--project", path.to_str().unwrap()];
        command.extend_from_slice(args);
        cli(&command)
    };
    let run = |args: &[&str]| {
        let value = call(args);
        assert_eq!(value["ok"], true, "{args:?}: {value}");
        value["result"].clone()
    };
    let doc = || run(&["timeline", "document"]);
    let request = |operation: &str, payload: Value| {
        std::fs::write(&input, payload.to_string()).unwrap();
        let revision = doc()["revision"].to_string();
        call(&["timeline", operation, "--base-revision", &revision, "--input", input.to_str().unwrap()])
    };
    let plan = |target: Value| {
        let value = request("cut-audio", target);
        assert_eq!(value["ok"], true, "{value}");
        value["result"].clone()
    };
    let apply = |plan: Value, start: u64, end: u64, action: &str| {
        request("edit", serde_json::json!({"op":"edit_cut_audio","plan":plan,"range":{"start":start,"end":end},"action":action}))
    };
    let newest_trace = || doc()["editTraces"].as_array().unwrap().iter().rev()
        .find(|trace| trace.get("deleteId").is_some()).unwrap()["deleteId"].clone();

    run(&["project", "create"]);
    run(&["asset", "add", "--input", audio.to_str().unwrap()]);
    // No word times and no speech models are required for this path.
    let original = doc();
    assert!(original["words"].as_array().unwrap().is_empty());
    let length = original["timeline"]["sampleCount"].as_u64().unwrap();
    let target = serde_json::json!({"kind":"delete","clipId":original["timeline"]["clips"][0]["id"],
        "range":{"start":3000,"end":6000}});
    assert_eq!(request("cut-audio",target)["ok"], false);
    assert_eq!(doc(),original);
    let removed = request("edit",serde_json::json!({"op":"delete_ranges","ranges":[{"start":3300,"end":5300}]}));
    assert_eq!(removed["ok"],true,"{removed}");
    let before_tune = doc();
    assert_eq!(before_tune["timeline"]["sampleCount"],length-2000);
    assert_eq!(request("cut-audio",serde_json::json!({"kind":"trace","deleteId":newest_trace()}))["ok"],false);
    let edge = |side:&str| plan(serde_json::json!({"kind":"endpoint","deleteId":newest_trace(),"edge":side}));
    let choice = edge("left");
    assert_eq!(doc(),before_tune);
    assert_eq!(choice["original"],serde_json::json!({"start":3300,"end":5300}));
    assert_eq!(choice["adjustable"],true);
    assert_ne!(choice["window"],choice["original"]);
    assert_eq!(apply(choice.clone(),3200,length+1,"adjust")["error"]["code"],"CUT_AUDIO_UNAVAILABLE");
    assert_eq!(apply(choice.clone(),3200,5000,"adjust")["error"]["code"],"CUT_AUDIO_UNAVAILABLE");
    for action in ["delete","restore"] {
        assert_eq!(apply(choice.clone(),3200,5300,action)["ok"],false);
    }
    let mut tampered=choice.clone();
    tampered["stream"]=1.into();
    assert_eq!(apply(tampered,3200,5300,"adjust")["error"]["code"],"CUT_AUDIO_CHANGED");
    assert_eq!(doc(),before_tune);
    assert_eq!(apply(choice.clone(),3200,5300,"adjust")["ok"],true);
    assert_eq!(apply(choice,3400,5300,"adjust")["error"]["code"],"CUT_AUDIO_CHANGED");
    assert_eq!(apply(edge("right"),3200,5000,"adjust")["ok"],true);
    let after = doc();
    assert_eq!(after["timeline"]["sampleCount"], length - 1800);
    let pieces = after["timeline"]["clips"].as_array().unwrap();
    assert_eq!(pieces.first().unwrap()["sourceEndFrame"], 3200);
    // A restored suffix can be a distinct implementation clip before the
    // untouched right side. The first sample after the splice is the contract.
    let after_splice = pieces.iter().find(|clip| clip["timelineStartFrame"] == 3200).unwrap();
    assert_eq!(after_splice["sourceStartFrame"], 5000);
    let second = edge("left");
    assert_eq!(second["adjustable"],true);
    assert_eq!(apply(second,3500,5000,"adjust")["ok"],true);
    assert_eq!(apply(edge("right"),3500,5400,"adjust")["ok"],true);
    assert_eq!(doc()["timeline"]["sampleCount"],length-1900);
    for _ in 0..4 {
        run(&["edit", "undo", "--base-revision", &doc()["revision"].to_string()]);
    }
    let mut undone_timeline = doc()["timeline"].clone();
    let mut before_timeline = before_tune["timeline"].clone();
    let new_revision = undone_timeline.as_object_mut().unwrap().remove("revision").unwrap();
    let old_revision = before_timeline.as_object_mut().unwrap().remove("revision").unwrap();
    assert!(new_revision.as_u64() > old_revision.as_u64());
    assert_eq!(undone_timeline, before_timeline, "undo restores the exact audio layout and creates a new revision");
    assert_eq!(doc()["editTraces"], before_tune["editTraces"]);
    let restored = request("edit",serde_json::json!({"op":"restore_delete_audio","deleteId":newest_trace(),"range":{"start":600,"end":1000}}));
    assert_eq!(restored["ok"],true);
    assert_eq!(doc()["timeline"]["sampleCount"],length-1600);
    assert_eq!(doc()["editTraces"].as_array().unwrap().len(),2);
    let left = edge("left");
    assert!(left["window"]["start"].as_u64().unwrap()>3900,"must not borrow neighbouring deletion");

    // An audio-only slip before importing the transcript reproduces the
    // logical/physical mismatch in older projects.
    let right = edge("right");
    let start = right["original"]["start"].as_u64().unwrap();
    let stream = right["stream"].to_string();
    assert_eq!(apply(right, start, 6000, "adjust")["ok"],true);
    let layout = doc()["timeline"]["clips"].clone();
    std::fs::write(&input, r#"{"words":[
        {"id":"gone","text":"还","startUs":112000,"endUs":118000,"characterTimed":true},
        {"id":"edge","text":"这","startUs":121000,"endUs":130000,"characterTimed":true}
    ]}"#).unwrap();
    run(&["track","put-document","--asset","asset-1","--stream",&stream,"--input",input.to_str().unwrap()]);
    let projected = doc();
    assert_eq!(projected["timeline"]["clips"],layout);
    assert_eq!(projected["words"].as_array().unwrap().len(),1);
    let word = &projected["words"][0];
    assert_eq!(word["text"],"这");
    assert_eq!(word["partial"],true);
    assert_eq!(word["characterTimed"],true);
    assert!(word["endFrame"].as_u64().unwrap()>word["startFrame"].as_u64().unwrap());
}

#[test]
fn thirty_second_text_cut_restores_two_sentences_and_keeps_two_independent_local_edges() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("long.podedit");
    let wav = temp.path().join("long.wav");
    let input = temp.path().join("request.json");
    assert!(Command::new("ffmpeg").args([
        "-v", "error", "-f", "lavfi", "-i", "sine=duration=32:sample_rate=48000",
    ]).arg(&wav).status().unwrap().success());
    let call = |args: &[&str]| {
        let mut command = vec!["--project", path.to_str().unwrap()];
        command.extend_from_slice(args);
        cli(&command)
    };
    let ok = |args: &[&str]| {
        let value = call(args);
        assert_eq!(value["ok"], true, "{args:?}: {value}");
        value["result"].clone()
    };
    let doc = || ok(&["timeline", "document"]);
    let edit = |verb: &str, value: Value| {
        std::fs::write(&input, value.to_string()).unwrap();
        call(&["timeline", verb, "--base-revision", &doc()["revision"].to_string(),
            "--input", input.to_str().unwrap()])
    };
    let cut_id = || doc()["editTraces"].as_array().unwrap().iter()
        .find_map(|trace| trace.get("deleteId").cloned()).unwrap();
    ok(&["project", "create"]);
    ok(&["asset", "add", "--input", wav.to_str().unwrap()]);
    let document = serde_json::json!({"words":[
        {"id":"left","text":"甲","startUs":2_000_000,"endUs":3_000_000,"characterTimed":true},
        {"id":"first","text":"山河。","startUs":3_000_000,"endUs":15_000_000},
        {"id":"second","text":"风雨。","startUs":15_000_000,"endUs":28_000_000},
        {"id":"right","text":"丁","startUs":28_000_000,"endUs":30_000_000,"characterTimed":true}
    ]});
    std::fs::write(&input, document.to_string()).unwrap();
    ok(&["track", "put-document", "--asset", "asset-1", "--stream", "0", "--input", input.to_str().unwrap()]);
    let start_len = doc()["timeline"]["sampleCount"].as_u64().unwrap();
    std::fs::write(&input, r#"{"quote":"甲山河。风雨。丁"}"#).unwrap();
    ok(&["document", "delete-text", "--input", input.to_str().unwrap(), "--apply"]);
    assert_eq!(doc()["timeline"]["sampleCount"], start_len - 28 * 48000);
    let baseline=doc();
    let target=serde_json::json!({"deleteId":cut_id(),"selection":{"start":4,"end":7}});
    let view=edit("deleted-audio",target);
    assert_eq!(view["ok"],true,"{view}");
    let view=&view["result"];
    assert_eq!(view["selected"],serde_json::json!({"start":624000,"end":1248000}));
    assert_eq!(view["detail"].as_array().unwrap().len(),320);
    assert!(view["window"]["end"].as_u64().unwrap()-view["window"]["start"].as_u64().unwrap()<=480000);
    assert_eq!(edit("deleted-audio",serde_json::json!({"deleteId":cut_id(),"window":{"start":0,"end":480001}}))["ok"],false);
    for context in [false,true] {
        let out=temp.path().join(format!("listen-{context}.wav"));
        std::fs::write(&input,serde_json::json!({"deleteId":cut_id(),"range":{"start":48000,"end":96000},"context":context}).to_string()).unwrap();
        let sample=ok(&["timeline","deleted-audition","--input",input.to_str().unwrap(),"--base-revision",&baseline["revision"].to_string(),"--output",out.to_str().unwrap()]);
        assert_eq!(sample["sampleCount"],if context {240000} else {48000});
        assert!(out.metadata().unwrap().len()>44);
    }
    assert_eq!(doc(),baseline);
    let audition=temp.path().join("selected.wav");
    std::fs::write(&input,serde_json::json!({"deleteId":cut_id(),"deleteIds":[cut_id()],"selection":{"start":4,"end":7},
        "range":{"start":0,"end":960000}}).to_string()).unwrap();
    let selected=ok(&["timeline","deleted-audition","--input",input.to_str().unwrap(),"--base-revision",&baseline["revision"].to_string(),"--output",audition.to_str().unwrap()]);
    assert_eq!(selected["sampleCount"],624000);
    // The outer context is heard once, even with a selection spanning pages.
    for (n,start,end) in [(0,0,960000),(1,960000,1200000)] {
        let out=temp.path().join(format!("paged-{n}.wav"));
        std::fs::write(&input,serde_json::json!({"deleteId":cut_id(),"range":{"start":start,"end":end},
            "context":true,"contextRange":{"start":0,"end":1200000}}).to_string()).unwrap();
        let page=ok(&["timeline","deleted-audition","--input",input.to_str().unwrap(),"--base-revision",&baseline["revision"].to_string(),"--output",out.to_str().unwrap()]);
        assert_eq!(page["sampleCount"],end-start+96000);
    }
    assert_eq!(doc(),baseline);
    let left = edit("cut-audio", serde_json::json!({"kind":"endpoint","deleteId":cut_id(),"edge":"left"}));
    assert_eq!(left["ok"], true, "{left}");
    let plan = left["result"].clone();
    assert_eq!(plan["window"], serde_json::json!({"start":1,"end":336000}));
    assert_eq!(plan["original"], serde_json::json!({"start":96000,"end":1440000}));
    let adjust = |plan: Value, start: u64, end: u64| edit("edit",
        serde_json::json!({"op":"edit_cut_audio","plan":plan,"range":{"start":start,"end":end},"action":"adjust"}));
    let right_plan = || edit("cut-audio", serde_json::json!({"kind":"endpoint","deleteId":cut_id(),"edge":"right"}))["result"].clone();
    assert_eq!(adjust(right_plan(),96000,28*48000)["ok"],true);
    assert_eq!(doc()["words"][0]["text"],"丁");
    assert_eq!(doc()["editTraces"][0]["text"],"甲山河。风雨。");
    assert_eq!(adjust(right_plan(),96000,30*48000)["ok"],true);
    assert_eq!(doc()["words"],serde_json::json!([]));
    assert_eq!(doc()["editTraces"][0]["text"],"甲山河。风雨。丁");
    for _ in 0..2 {
        ok(&["edit","undo","--base-revision",&doc()["revision"].to_string()]);
    }
    let plan = edit("cut-audio", serde_json::json!({"kind":"endpoint","deleteId":cut_id(),"edge":"left"}))["result"].clone();
    let wrong_edge = adjust(plan.clone(), 102000, 1434000);
    assert_eq!(wrong_edge["error"]["code"], "CUT_AUDIO_UNAVAILABLE");
    assert_eq!(doc()["timeline"]["sampleCount"], start_len - 28 * 48000);
    let moved = adjust(plan, 102000, 1440000);
    assert_eq!(moved["ok"], true, "{moved}");
    let right = edit("cut-audio", serde_json::json!({"kind":"endpoint","deleteId":cut_id(),"edge":"right"}));
    assert_eq!(right["ok"], true, "{right}");
    let plan = right["result"].clone();
    assert_eq!(plan["window"], serde_json::json!({"start":1200000,"end":1535999}));
    assert_eq!(plan["original"], serde_json::json!({"start":102000,"end":1440000}));
    let moved = adjust(plan, 102000, 1434000);
    assert_eq!(moved["ok"], true, "{moved}");
    assert_eq!(doc()["timeline"]["sampleCount"], start_len - 28 * 48000 + 12000);
    for _ in 0..2 {
        ok(&["edit", "undo", "--base-revision", &doc()["revision"].to_string()]);
    }
    assert_eq!(doc()["timeline"]["sampleCount"], start_len - 28 * 48000);
    let middle = edit("edit", serde_json::json!({"op":"restore_delete","deleteId":cut_id(),
        "selection":{"start":1,"end":7}}));
    assert_eq!(middle["ok"], true, "{middle}");
    let restored = doc();
    assert_eq!(restored["timeline"]["sampleCount"], start_len - 3 * 48000);
    assert_eq!(restored["words"].as_array().unwrap().iter().map(|word| word["text"].as_str().unwrap())
        .collect::<String>(), "山河。风雨。");
    assert_eq!(restored["editTraces"].as_array().unwrap().len(), 2);
}

#[test]
fn touching_deleted_ranges_have_one_join_with_separate_safe_outer_boundaries_and_draft_audition() {
    let temp = tempfile::tempdir().unwrap();
    let file = |name: &str| temp.path().join(name);
    let project = file("touching.podedit");
    let audio = file("source.wav");
    let input = file("request.json");
    let before_audio = file("before.wav");
    let proposed = file("proposed.wav");
    let committed_audio = file("committed.wav");
    // Use three different synthetic tones: the central 880Hz material is removed.
    assert!(Command::new("ffmpeg").args([
        "-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=10:r=48000",
        "-f", "lavfi", "-i", "sine=f=880:d=10:r=48000",
        "-f", "lavfi", "-i", "sine=f=220:d=12:r=48000",
        "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1",
    ]).arg(&audio).status().unwrap().success());
    let call = |args: &[&str]| {
        let mut command = vec!["--project", project.to_str().unwrap()];
        command.extend_from_slice(args);
        cli(&command)
    };
    let ok = |args: &[&str]| {
        let value = call(args);
        assert_eq!(value["ok"], true, "{args:?}: {value}");
        value["result"].clone()
    };
    let doc = || ok(&["timeline", "document"]);
    let rev = || doc()["revision"].to_string();
    let json = |verb: &str, value: Value| {
        std::fs::write(&input, value.to_string()).unwrap();
        call(&["timeline", verb, "--base-revision", &rev(), "--input", input.to_str().unwrap()])
    };
    let audition = |plan: &Value, range: Value, output: &std::path::Path| {
        if output.exists() { std::fs::remove_file(output).unwrap(); }
        std::fs::write(&input, serde_json::json!({"plan":plan,"range":range}).to_string()).unwrap();
        ok(&["timeline", "cut-audition", "--base-revision", &rev(), "--input",
            input.to_str().unwrap(), "--output", output.to_str().unwrap()])
    };
    ok(&["project", "create"]);
    ok(&["asset", "add", "--input", audio.to_str().unwrap()]);
    for (start, end) in [(480000, 672000), (480000, 768000)] {
        let result = json("edit", serde_json::json!({"op":"delete_ranges","ranges":[{"start":start,"end":end}]}));
        assert_eq!(result["ok"], true, "{result}");
    }
    let baseline = doc();
    let deleted = baseline["editTraces"].as_array().unwrap();
    assert_eq!(deleted.len(), 2);
    assert_eq!(deleted[0]["frame"], deleted[1]["frame"]);
    let joins: Vec<_> = deleted.iter().filter_map(|trace| trace.get("cutJoin")).collect();
    assert_eq!(joins, vec![&serde_json::json!({"left":deleted[0]["deleteId"],"right":deleted[1]["deleteId"],"order":[deleted[0]["deleteId"],deleted[1]["deleteId"]]})]);
    let endpoint = |id: Value, edge: &str| json("cut-audio",
        serde_json::json!({"kind":"endpoint","deleteId":id,"edge":edge}));
    assert_eq!(endpoint(deleted[0]["deleteId"].clone(), "right")["error"]["code"], "CUT_AUDIO_UNAVAILABLE");
    let opened = endpoint(deleted[0]["deleteId"].clone(), "left");
    assert_eq!(opened["ok"], true, "{opened}");
    let plan = &opened["result"];
    assert_eq!(plan["adjustable"], true);
    assert_eq!(plan["window"], serde_json::json!({"start":240000,"end":671999}));
    assert_eq!(plan["display"], serde_json::json!({"start":240000,"end":720000}));
    assert_eq!(plan["shade"], serde_json::json!({"start":480000,"end":960000}));
    assert_eq!(plan["join"], 480000);
    let mut changed = plan.clone();
    changed["projectId"] = serde_json::json!("different-project");
    for range in [plan["original"].clone(), serde_json::json!({"start":537600,"end":672000})] {
        std::fs::write(&input, serde_json::json!({"plan":changed,"range":range}).to_string()).unwrap();
        let rejected = call(&["timeline", "cut-audition", "--base-revision", &rev(), "--input",
            input.to_str().unwrap(), "--output", proposed.to_str().unwrap()]);
        assert_eq!(rejected["error"]["code"], "CUT_AUDIO_CHANGED", "{rejected}");
        assert!(!proposed.exists());
        let saved = json("edit", serde_json::json!({"op":"edit_cut_audio","plan":changed,
            "range":range,"action":"adjust"}));
        assert_eq!(saved["error"]["code"], "CUT_AUDIO_CHANGED", "{saved}");
        assert_eq!(doc(), baseline);
    }
    let same_kept = |start: &str, end: &str, expected: &std::path::Path, audition: &std::path::Path| {
        if expected.exists() { std::fs::remove_file(expected).unwrap(); }
        ok(&["timeline", "preview", "--base-revision", &rev(), "--start-us", start,
            "--end-us", end, "--output", expected.to_str().unwrap()]);
        assert_eq!(std::fs::read(expected).unwrap(), std::fs::read(audition).unwrap(),
            "audition contains only its matching retained side, frame for frame");
    };
    assert_eq!(audition(plan, plan["original"].clone(), &before_audio)["sampleCount"], 240000);
    let ordinary = file("ordinary.wav");
    same_kept("5000000", "10000000", &ordinary, &before_audio);
    let original_right = endpoint(deleted[1]["deleteId"].clone(), "right");
    assert_eq!(original_right["ok"], true, "{original_right}");
    let original_right = &original_right["result"];
    assert_eq!(audition(original_right, original_right["original"].clone(), &before_audio)["sampleCount"], 240000);
    same_kept("10000000", "15000000", &ordinary, &before_audio);

    let crossed = json("edit", serde_json::json!({"op":"edit_cut_audio","plan":plan,
        "range":{"start":672001,"end":672000},"action":"adjust"}));
    assert_eq!(crossed["error"]["code"],"CUT_AUDIO_UNAVAILABLE");
    assert_eq!(doc(), baseline);
    let draft = serde_json::json!({"start":537600,"end":672000});
    assert_eq!(audition(plan, draft.clone(), &proposed)["sampleCount"], 240000);
    assert_eq!(doc(), baseline, "audition is not an edit");
    let applied = json("edit", serde_json::json!({"op":"edit_cut_audio","plan":plan,"range":draft,"action":"adjust"}));
    assert_eq!(applied["ok"], true, "{applied}");
    let after = doc();
    let remaining = after["editTraces"].as_array().unwrap();
    assert_eq!(remaining.len(), 2, "both deletions stay independently recoverable");
    for (actual, before) in remaining.iter().zip(deleted) {
        for field in ["deleteId", "text", "kind", "reason"] {
            assert_eq!(actual[field], before[field], "stable edit trace {field}");
        }
    }
    assert_eq!(after["timeline"]["sampleCount"].as_u64().unwrap(), baseline["timeline"]["sampleCount"].as_u64().unwrap()+57600);
    same_kept("6200000", "11200000", &committed_audio, &proposed);

    let right = endpoint(deleted[1]["deleteId"].clone(), "right");
    assert_eq!(right["ok"], true, "{right}");
    assert_eq!(right["result"]["adjustable"], true);
    let right_range = serde_json::json!({"start":672000,"end":902400});
    assert_eq!(audition(&right["result"], right_range.clone(), &proposed)["sampleCount"], 240000);
    let right_edit = json("edit", serde_json::json!({"op":"edit_cut_audio","plan":right["result"],"range":right_range,"action":"adjust"}));
    assert_eq!(right_edit["ok"], true, "{right_edit}");
    let recovered = doc();
    assert_eq!(recovered["timeline"]["sampleCount"].as_u64().unwrap(), after["timeline"]["sampleCount"].as_u64().unwrap()+57600);
    assert_eq!(recovered["timeline"]["clips"].as_array().unwrap().len(), 2,
        "audio-only adjustment must not introduce another clip seam");
    same_kept("11200000", "16200000", &committed_audio, &proposed);

    // Moving back towards the retained audio cuts rather than restores. Both
    // auditions remain bounded by their respective draft endpoint.
    let left = endpoint(deleted[0]["deleteId"].clone(), "left");
    let left = &left["result"];
    let draft = serde_json::json!({"start":441600,"end":672000});
    assert_eq!(audition(left, draft.clone(), &proposed)["sampleCount"], 240000);
    let removed = json("edit", serde_json::json!({"op":"edit_cut_audio","plan":left,"range":draft,"action":"adjust"}));
    assert_eq!(removed["ok"], true, "{removed}");
    assert_eq!(doc()["timeline"]["sampleCount"].as_u64().unwrap(), recovered["timeline"]["sampleCount"].as_u64().unwrap()-96000);
    same_kept("4200000", "9200000", &committed_audio, &proposed);
    let right = endpoint(deleted[1]["deleteId"].clone(), "right");
    let right = &right["result"];
    let draft = serde_json::json!({"start":672000,"end":1008000});
    assert_eq!(audition(right, draft.clone(), &proposed)["sampleCount"], 240000);
    let removed = json("edit", serde_json::json!({"op":"edit_cut_audio","plan":right,"range":draft,"action":"adjust"}));
    assert_eq!(removed["ok"], true, "{removed}");
    assert_eq!(doc()["timeline"]["sampleCount"].as_u64().unwrap()+86400, baseline["timeline"]["sampleCount"].as_u64().unwrap());
    same_kept("9200000", "14200000", &committed_audio, &proposed);
    let separate = json("edit", serde_json::json!({"op":"delete_ranges","ranges":[{"start":624000,"end":633600}]}));
    assert_eq!(separate["ok"], true, "{separate}");
    let distinct = doc();
    assert_eq!(distinct["editTraces"].as_array().unwrap().iter().filter(|trace|
        trace.get("cutJoin").is_some()).count(), 2, "retained sound separates two actual joins");
    let blocked = endpoint(deleted[1]["deleteId"].clone(), "right");
    assert_eq!(blocked["ok"], true, "{blocked}");
    assert_eq!(blocked["result"]["window"]["end"], 1190399);
    let past = json("edit",serde_json::json!({"op":"edit_cut_audio","plan":blocked["result"],
        "range":{"start":672000,"end":1190400},"action":"adjust"}));
    assert_eq!(past["error"]["code"], "CUT_AUDIO_UNAVAILABLE", "{past}");
    assert_eq!(doc(), distinct, "dragging cannot merge the other cut");
}

#[test]
fn cold_waveform_and_nearby_words_follow_each_original_endpoint_not_the_edited_join() {
    let temp = tempfile::tempdir().unwrap();
    for rate in [48000, 44100] {
        let project = temp.path().join(format!("endpoints-{rate}.podedit"));
        let audio = temp.path().join(format!("asymmetric-{rate}.wav"));
        let input = temp.path().join(format!("request-{rate}.json"));
        // Deliberately asymmetric envelopes, in opposite stereo phase. A
        // whole-file peak or a downmix to silence cannot pass this test.
        let amplitude = "if(lt(t,14),0.14,if(lt(t,20),0.8,if(lt(t,31),0.35,0.62)))";
        let signal = format!("({amplitude})*sin(2*PI*301*t)");
        let fixture = format!("aevalsrc=exprs='{signal}|-({signal})':s={rate}:d=38");
        assert!(Command::new("ffmpeg").args(["-v", "error", "-f", "lavfi", "-i", &fixture, "-c:a", "pcm_s16le"])
            .arg(&audio).status().unwrap().success());
        let run = |args: &[&str]| {
            let mut command = vec!["--project", project.to_str().unwrap()];
            command.extend_from_slice(args);
            let result = cli(&command);
            assert_eq!(result["ok"], true, "{args:?}: {result}");
            result["result"].clone()
        };
        let doc = || run(&["timeline", "document"]);
        let rev = || doc()["revision"].to_string();
        let write = |value: Value| std::fs::write(&input, value.to_string()).unwrap();
        run(&["project", "create"]);
        run(&["asset", "add", "--input", audio.to_str().unwrap()]);
        write(serde_json::json!({"words":[
            {"id":"before","text":"真实左侧保留","startUs":12_000_000,"endUs":13_000_000},
            {"id":"cross-left","text":"跨越起点的整句","startUs":13_700_000,"endUs":14_200_000},
            {"id":"begin","text":"真实删段开头","startUs":14_500_000,"endUs":15_000_000},
            {"id":"end","text":"真实删段尾部","startUs":29_000_000,"endUs":30_000_000},
            {"id":"cross-right","text":"跨越终点的整句","startUs":30_600_000,"endUs":31_200_000},
            {"id":"after","text":"真实右侧保留","startUs":31_500_000,"endUs":32_000_000}
        ]}));
        run(&["track", "put-document", "--asset", "asset-1", "--stream", "0", "--input", input.to_str().unwrap()]);
        write(serde_json::json!({"op":"delete_ranges","ranges":[{"start":14*48000,"end":31*48000}]}));
        run(&["timeline", "edit", "--base-revision", &rev(), "--input", input.to_str().unwrap()]);
        let before = doc();
        let id = before["editTraces"].as_array().unwrap().iter()
            .find_map(|trace| trace["deleteId"].as_str()).unwrap();
        let cache = std::path::PathBuf::from(format!("{}.pcm-cache", project.display()));
        let cache_state = || cache.read_dir().ok().map(|entries| {
            let mut files = entries.map(|entry| entry.unwrap().file_name()).collect::<Vec<_>>();
            files.sort();
            files
        });
        let initial_cache = cache_state();
        let detail = |edge: &str| {
            write(serde_json::json!({"kind":"endpoint","deleteId":id,"edge":edge}));
            let version = rev();
            run(&["timeline", "cut-audio", "--base-revision", &version, "--input", input.to_str().unwrap(), "--detail"])
        };
        let cold_left = detail("left");
        let cold_right = detail("right");
        assert_eq!(cold_left["join"], cold_right["join"]);
        assert_eq!(cold_left["boundary"]["frame"], 14 * 48000);
        assert_eq!(cold_right["boundary"]["frame"], 31 * 48000);
        assert_eq!(cold_left["display"], serde_json::json!({"start":9*48000,"end":19*48000}));
        assert_eq!(cold_right["display"], serde_json::json!({"start":26*48000,"end":36*48000}));
        assert_eq!(cold_left["boundary"]["occurrence"], cold_right["boundary"]["occurrence"]);
        assert_eq!(cold_left["boundary"]["words"], serde_json::json!([
            {"text":"真实左侧保留","start":12*48000,"end":13*48000},
            {"text":"真实删段开头","start":696000,"end":15*48000}
        ]));
        assert_eq!(cold_right["boundary"]["words"], serde_json::json!([
            {"text":"真实删段尾部","start":29*48000,"end":30*48000},
            {"text":"真实右侧保留","start":1512000,"end":32*48000}
        ]));
        let height = |plan: &Value, index: usize| {
            let peaks = plan["detail"].as_array().unwrap_or_else(|| panic!("missing authentic local waveform: {plan}"));
            assert_eq!(peaks.len(), 320);
            peaks[index].as_f64().unwrap()
        };
        for (value, expected) in [
            (height(&cold_left, 80), 0.14), (height(&cold_left, 230), 0.8),
            (height(&cold_right, 80), 0.35), (height(&cold_right, 230), 0.62),
        ] {
            assert!((value - expected).abs() < 0.02, "{rate}: {value} != {expected}");
        }
        assert_eq!(cache_state(), initial_cache, "opening either endpoint writes no playback/full-wave cache");
        run(&["wave", "prepare", "--asset", "asset-1", "--stream", "0"]);
        let warm_left = detail("left");
        let warm_right = detail("right");
        for (cold, warm) in [(&cold_left, warm_left), (&cold_right, warm_right)] {
            assert_eq!(cold["boundary"], warm["boundary"]);
            for i in [80, 230] {
                assert!((height(cold, i) - height(&warm, i)).abs() < 0.004, "{rate}: cached and cold samples agree");
            }
        }
        assert_eq!(doc(), before);
        // A complete crossing moves the word between the manuscript and the
        // deletion exactly once. Source alignment and unrelated IDs survive.
        if rate == 48000 {
            let lexical = |value: &Value| value["words"].as_array().unwrap().iter()
                .map(|word| serde_json::json!([word["id"], word["text"]])).collect::<Vec<_>>();
            let trace = |value: &Value| value["editTraces"].as_array().unwrap().iter()
                .map(|item| serde_json::json!([item["deleteId"], item["kind"], item["text"]])).collect::<Vec<_>>();
            let length = |value: &Value| value["timeline"]["sampleCount"].as_u64().unwrap();
            let apply = |plan: Value, start: u64| {
                write(serde_json::json!({"op":"edit_cut_audio","plan":plan,"range":{"start":start,"end":31*48000},"action":"adjust"}));
                run(&["timeline", "edit", "--base-revision", &rev(), "--input", input.to_str().unwrap()]);
                doc()
            };
            let aligned = || run(&["track", "read-document", "--asset", "asset-1", "--stream", "0"]);
            let original_alignment = aligned();
            let trimmed = apply(cold_left, 624000);
            let mut expected = lexical(&before);
            assert_eq!(expected.remove(1)[1], "跨越起点的整句");
            assert_eq!(lexical(&trimmed), expected);
            assert_eq!(trace(&trimmed)[0][2], "跨越起点的整句真实删段开头真实删段尾部");
            assert_eq!(length(&trimmed), length(&before)-48000);
            assert_eq!(aligned(), original_alignment);
            run(&["edit", "undo", "--base-revision", &rev()]);
            let undone = doc();
            assert_eq!(lexical(&undone), lexical(&before));
            assert_eq!(trace(&undone), trace(&before));
            assert_eq!(length(&undone), length(&before));
            run(&["edit", "redo", "--base-revision", &rev()]);
            let redone = doc();
            assert_eq!(lexical(&redone), lexical(&trimmed));
            assert_eq!(trace(&redone), trace(&trimmed));
            assert_eq!(length(&redone), length(&trimmed));
            // Undo restores the original per-edit safety window.
            run(&["edit", "undo", "--base-revision", &rev()]);
            let returned = apply(detail("left"), 729600);
            let mut recovered = lexical(&returned);
            assert_eq!(recovered.remove(2)[1],"真实删段开头");
            assert_eq!(recovered, lexical(&before));
            assert_eq!(trace(&returned)[0][2], "真实删段尾部");
            assert_eq!(length(&returned), length(&before)+57600);
            assert_eq!(aligned(), original_alignment);
        }
    }
}

#[test]
fn audition_stays_on_current_side_when_a_real_clip_boundary_is_nearer_than_five_seconds() {
    let temp = tempfile::tempdir().unwrap();
    let file = |name: &str| temp.path().join(name);
    let project = file("nearby.podedit");
    let input = file("request.json");
    let run = |args: &[&str]| {
        let mut command = vec!["--project", project.to_str().unwrap()];
        command.extend_from_slice(args);
        let value = cli(&command);
        assert_eq!(value["ok"], true, "{args:?}: {value}");
        value["result"].clone()
    };
    let request = |verb: &str, payload: Value, extra: &[&str]| {
        std::fs::write(&input, payload.to_string()).unwrap();
        let revision = run(&["timeline", "document"])["revision"].to_string();
        let mut args = vec!["timeline", verb, "--input", input.to_str().unwrap(), "--base-revision", &revision];
        args.extend_from_slice(extra);
        run(&args)
    };
    run(&["project", "create"]);
    for (source, signal) in [("original.wav", "sine=f=440:d=8:r=48000"), ("foreign.wav", "sine=f=910:d=1:r=48000")] {
        let path = file(source);
        assert!(Command::new("ffmpeg").args(["-v","error","-f","lavfi","-i",signal]).arg(&path).status().unwrap().success());
        run(&["asset", "add", "--input", path.to_str().unwrap()]);
    }
    request("edit", serde_json::json!({"op":"insert_asset","assetId":"asset-2","atFrame":134400}), &[]);
    request("edit", serde_json::json!({"op":"delete_ranges","ranges":[{"start":192000,"end":288000}]}), &[]);
    let doc = run(&["timeline", "document"]);
    let id = &doc["editTraces"].as_array().unwrap().iter().find(|trace| trace.get("deleteId").is_some()).unwrap()["deleteId"];
    for (edge, frames, from, to) in [("left", 9600, "3800000", "4000000"), ("right", 144000, "4000000", "7000000")] {
        let plan = request("cut-audio", serde_json::json!({"kind":"endpoint","deleteId":id,"edge":edge}), &[]);
        if edge == "left" {
            assert_eq!(plan["window"]["start"], 134401, "can trim to the adjoining clip, not across it");
        }
        let actual = file(&format!("{edge}-actual.wav"));
        let expected = file(&format!("{edge}-expected.wav"));
        let out = request("cut-audition",serde_json::json!({"plan":plan,"range":plan["original"]}), &["--output",actual.to_str().unwrap()]);
        assert_eq!(out["sampleCount"], frames, "{edge} must stop before the neighboring clip");
        run(&["timeline","preview","--base-revision",&doc["revision"].to_string(),"--start-us",from,"--end-us",to,"--output",expected.to_str().unwrap()]);
        assert_eq!(std::fs::read(actual).unwrap(),std::fs::read(expected).unwrap());
    }
    assert_eq!(run(&["timeline", "document"]), doc);
}

#[test]
fn restores_audio_by_relative_frames_without_transcription() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("audio.podedit");
    let input = temp.path().join("operation.json");
    let audio = temp.path().join("sample.mkv");
    mix_fixture(&audio);
    let call = |args: &[&str]| {
        let mut command = vec!["--project", path.to_str().unwrap()];
        command.extend_from_slice(args);
        cli(&command)
    };
    assert_eq!(call(&["project", "create"])["ok"], true);
    assert_eq!(call(&["asset", "add", "--input", audio.to_str().unwrap()])["ok"], true);
    let doc = || call(&["timeline", "document"])["result"].clone();
    let edit = |value: Value| {
        std::fs::write(&input, value.to_string()).unwrap();
        call(&["timeline","edit","--base-revision",&doc()["revision"].to_string(),"--input",input.to_str().unwrap()])
    };
    assert_eq!(edit(serde_json::json!({"op":"delete_ranges","ranges":[{"start":3300,"end":5300}]}))["ok"],true);
    let before = doc();
    let trace = &before["editTraces"][0];
    assert_eq!(trace["audioFrames"],2000);
    let restore = |start: u64,end: u64| edit(serde_json::json!({"op":"restore_delete_audio",
        "deleteId":trace["deleteId"],"range":{"start":start,"end":end}}));
    for (start,end) in [(0,2001),(4,4),(8,2),(0,u64::MAX)] {
        assert_eq!(restore(start,end)["error"]["code"],"DELETE_RESTORE_CONFLICT");
        assert_eq!(doc(),before);
    }
    let result = restore(600,1000);
    assert_eq!(result["ok"],true,"{result}");
    let after = doc();
    assert_eq!(after["timeline"]["clips"][1]["sourceStartFrame"],3900);
    assert_eq!(after["timeline"]["clips"][1]["sourceEndFrame"],4300);
    let remaining = after["editTraces"].as_array().unwrap();
    assert_eq!(remaining.len(),2);
    assert!(remaining.iter().all(|t| t["canRestore"] == true));
    assert_eq!(remaining[0]["audioFrames"],600);
    assert_eq!(remaining[1]["audioFrames"],1000);
    assert_eq!(call(&["edit","undo","--base-revision",&after["revision"].to_string()])["ok"],true);
    assert_eq!(doc()["editTraces"],before["editTraces"]);
}
