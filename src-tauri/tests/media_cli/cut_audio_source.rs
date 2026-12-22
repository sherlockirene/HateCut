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
        assert!(
            Command::new("ffmpeg")
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &fixture,
                    "-c:a",
                    "pcm_s16le"
                ])
                .arg(&audio)
                .status()
                .unwrap()
                .success()
        );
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
        write(
            serde_json::json!({"op":"delete_ranges","ranges":[{"start":14*48000,"end":31*48000}]}),
        );
        run(&[
            "timeline",
            "edit",
            "--base-revision",
            &rev(),
            "--input",
            input.to_str().unwrap(),
        ]);
        let before = doc();
        let id = before["editTraces"]
            .as_array()
            .unwrap()
            .iter()
            .find_map(|trace| trace["deleteId"].as_str())
            .unwrap();
        let cache = std::path::PathBuf::from(format!("{}.pcm-cache", project.display()));
        let cache_state = || {
            cache.read_dir().ok().map(|entries| {
                let mut files = entries
                    .map(|entry| entry.unwrap().file_name())
                    .collect::<Vec<_>>();
                files.sort();
                files
            })
        };
        let initial_cache = cache_state();
        let detail = |edge: &str| {
            write(serde_json::json!({"kind":"endpoint","deleteId":id,"edge":edge}));
            let version = rev();
            run(&[
                "timeline",
                "cut-audio",
                "--base-revision",
                &version,
                "--input",
                input.to_str().unwrap(),
                "--detail",
            ])
        };
        let cold_left = detail("left");
        let cold_right = detail("right");
        assert_eq!(cold_left["join"], cold_right["join"]);
        assert_eq!(cold_left["boundary"]["frame"], 14 * 48000);
        assert_eq!(cold_right["boundary"]["frame"], 31 * 48000);
        assert_eq!(
            cold_left["display"],
            serde_json::json!({"start":9*48000,"end":19*48000})
        );
        assert_eq!(
            cold_right["display"],
            serde_json::json!({"start":26*48000,"end":36*48000})
        );
        assert_eq!(
            cold_left["boundary"]["occurrence"],
            cold_right["boundary"]["occurrence"]
        );
        assert_eq!(
            cold_left["boundary"]["words"],
            serde_json::json!([
                {"text":"真实左侧保留","start":12*48000,"end":13*48000},
                {"text":"真实删段开头","start":696000,"end":15*48000}
            ])
        );
        assert_eq!(
            cold_right["boundary"]["words"],
            serde_json::json!([
                {"text":"真实删段尾部","start":29*48000,"end":30*48000},
                {"text":"真实右侧保留","start":1512000,"end":32*48000}
            ])
        );
        let height = |plan: &Value, index: usize| {
            let peaks = plan["detail"]
                .as_array()
                .unwrap_or_else(|| panic!("missing authentic local waveform: {plan}"));
            assert_eq!(peaks.len(), 320);
            peaks[index].as_f64().unwrap()
        };
        for (value, expected) in [
            (height(&cold_left, 80), 0.14),
            (height(&cold_left, 230), 0.8),
            (height(&cold_right, 80), 0.35),
            (height(&cold_right, 230), 0.62),
        ] {
            assert!(
                (value - expected).abs() < 0.02,
                "{rate}: {value} != {expected}"
            );
        }
        assert_eq!(
            cache_state(),
            initial_cache,
            "opening either endpoint writes no playback/full-wave cache"
        );
        run(&["wave", "prepare", "--asset", "asset-1", "--stream", "0"]);
        let warm_left = detail("left");
        let warm_right = detail("right");
        for (cold, warm) in [(&cold_left, warm_left), (&cold_right, warm_right)] {
            assert_eq!(cold["boundary"], warm["boundary"]);
            for i in [80, 230] {
                assert!(
                    (height(cold, i) - height(&warm, i)).abs() < 0.004,
                    "{rate}: cached and cold samples agree"
                );
            }
        }
        assert_eq!(doc(), before);
        // A complete crossing moves the word between the manuscript and the
        // deletion exactly once. Source alignment and unrelated IDs survive.
        if rate == 48000 {
            let lexical = |value: &Value| {
                value["words"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|word| serde_json::json!([word["id"], word["text"]]))
                    .collect::<Vec<_>>()
            };
            let trace = |value: &Value| {
                value["editTraces"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|item| serde_json::json!([item["deleteId"], item["kind"], item["text"]]))
                    .collect::<Vec<_>>()
            };
            let length = |value: &Value| value["timeline"]["sampleCount"].as_u64().unwrap();
            let apply = |plan: Value, start: u64| {
                write(
                    serde_json::json!({"op":"edit_cut_audio","plan":plan,"range":{"start":start,"end":31*48000},"action":"adjust"}),
                );
                run(&[
                    "timeline",
                    "edit",
                    "--base-revision",
                    &rev(),
                    "--input",
                    input.to_str().unwrap(),
                ]);
                doc()
            };
            let aligned = || {
                run(&[
                    "track",
                    "read-document",
                    "--asset",
                    "asset-1",
                    "--stream",
                    "0",
                ])
            };
            let original_alignment = aligned();
            let trimmed = apply(cold_left, 624000);
            let mut expected = lexical(&before);
            assert_eq!(expected.remove(1)[1], "跨越起点的整句");
            assert_eq!(lexical(&trimmed), expected);
            assert_eq!(
                trace(&trimmed)[0][2],
                "跨越起点的整句真实删段开头真实删段尾部"
            );
            assert_eq!(length(&trimmed), length(&before) - 48000);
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
            assert_eq!(recovered.remove(2)[1], "真实删段开头");
            assert_eq!(recovered, lexical(&before));
            assert_eq!(trace(&returned)[0][2], "真实删段尾部");
            assert_eq!(length(&returned), length(&before) + 57600);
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
        let mut args = vec![
            "timeline",
            verb,
            "--input",
            input.to_str().unwrap(),
            "--base-revision",
            &revision,
        ];
        args.extend_from_slice(extra);
        run(&args)
    };
    run(&["project", "create"]);
    for (source, signal) in [
        ("original.wav", "sine=f=440:d=8:r=48000"),
        ("foreign.wav", "sine=f=910:d=1:r=48000"),
    ] {
        let path = file(source);
        assert!(
            Command::new("ffmpeg")
                .args(["-v", "error", "-f", "lavfi", "-i", signal])
                .arg(&path)
                .status()
                .unwrap()
                .success()
        );
        run(&["asset", "add", "--input", path.to_str().unwrap()]);
    }
    request(
        "edit",
        serde_json::json!({"op":"insert_asset","assetId":"asset-2","atFrame":134400}),
        &[],
    );
    request(
        "edit",
        serde_json::json!({"op":"delete_ranges","ranges":[{"start":192000,"end":288000}]}),
        &[],
    );
    let doc = run(&["timeline", "document"]);
    let id = &doc["editTraces"]
        .as_array()
        .unwrap()
        .iter()
        .find(|trace| trace.get("deleteId").is_some())
        .unwrap()["deleteId"];
    for (edge, frames, from, to) in [
        ("left", 9600, "3800000", "4000000"),
        ("right", 144000, "4000000", "7000000"),
    ] {
        let plan = request(
            "cut-audio",
            serde_json::json!({"kind":"endpoint","deleteId":id,"edge":edge}),
            &[],
        );
        if edge == "left" {
            assert_eq!(
                plan["window"]["start"], 134401,
                "can trim to the adjoining clip, not across it"
            );
        }
        let actual = file(&format!("{edge}-actual.wav"));
        let expected = file(&format!("{edge}-expected.wav"));
        let out = request(
            "cut-audition",
            serde_json::json!({"plan":plan,"range":plan["original"]}),
            &["--output", actual.to_str().unwrap()],
        );
        assert_eq!(
            out["sampleCount"], frames,
            "{edge} must stop before the neighboring clip"
        );
        run(&[
            "timeline",
            "preview",
            "--base-revision",
            &doc["revision"].to_string(),
            "--start-us",
            from,
            "--end-us",
            to,
            "--output",
            expected.to_str().unwrap(),
        ]);
        assert_eq!(
            std::fs::read(actual).unwrap(),
            std::fs::read(expected).unwrap()
        );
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
    assert_eq!(
        call(&["asset", "add", "--input", audio.to_str().unwrap()])["ok"],
        true
    );
    let doc = || call(&["timeline", "document"])["result"].clone();
    let edit = |value: Value| {
        std::fs::write(&input, value.to_string()).unwrap();
        call(&[
            "timeline",
            "edit",
            "--base-revision",
            &doc()["revision"].to_string(),
            "--input",
            input.to_str().unwrap(),
        ])
    };
    assert_eq!(
        edit(serde_json::json!({"op":"delete_ranges","ranges":[{"start":3300,"end":5300}]}))["ok"],
        true
    );
    let before = doc();
    let trace = &before["editTraces"][0];
    assert_eq!(trace["audioFrames"], 2000);
    let restore = |start: u64, end: u64| {
        edit(serde_json::json!({"op":"restore_delete_audio",
        "deleteId":trace["deleteId"],"range":{"start":start,"end":end}}))
    };
    for (start, end) in [(0, 2001), (4, 4), (8, 2), (0, u64::MAX)] {
        assert_eq!(
            restore(start, end)["error"]["code"],
            "DELETE_RESTORE_CONFLICT"
        );
        assert_eq!(doc(), before);
    }
    let result = restore(600, 1000);
    assert_eq!(result["ok"], true, "{result}");
    let after = doc();
    assert_eq!(after["timeline"]["clips"][1]["sourceStartFrame"], 3900);
    assert_eq!(after["timeline"]["clips"][1]["sourceEndFrame"], 4300);
    let remaining = after["editTraces"].as_array().unwrap();
    assert_eq!(remaining.len(), 2);
    assert!(remaining.iter().all(|t| t["canRestore"] == true));
    assert_eq!(remaining[0]["audioFrames"], 600);
    assert_eq!(remaining[1]["audioFrames"], 1000);
    assert_eq!(
        call(&[
            "edit",
            "undo",
            "--base-revision",
            &after["revision"].to_string()
        ])["ok"],
        true
    );
    assert_eq!(doc()["editTraces"], before["editTraces"]);
}
