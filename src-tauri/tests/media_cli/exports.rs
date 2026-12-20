#[test]
fn exports_use_the_edited_sequence_and_never_ignore_scope_flags() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let project = root.join("export.podedit");
    let media = root.join("sample.wav");
    assert!(
        Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=443:duration=2:sample_rate=48000"
            ])
            .arg(&media)
            .status()
            .unwrap()
            .success()
    );
    let run = |args: &[&str]| {
        let mut full = vec!["--project", project.to_str().unwrap()];
        full.extend(args);
        cli(&full)
    };
    let json_file = |name: &str, payload: Value| {
        let path = root.join(name);
        std::fs::write(&path, payload.to_string()).unwrap();
        path.to_str().unwrap().to_owned()
    };
    assert_eq!(run(&["project", "create"])["ok"], true);
    assert_eq!(
        run(&["asset", "add", "--input", media.to_str().unwrap()])["ok"],
        true
    );
    let track = json_file(
        "track.json",
        serde_json::json!({"words":[
            {"id":"first","text":"开场。","startUs":100000,"endUs":350000},
            {"id":"next","text":"重点。","startUs":700000,"endUs":1100000}
        ]}),
    );
    assert_eq!(
        run(&[
            "track",
            "put-document",
            "--asset",
            "asset-1",
            "--stream",
            "0",
            "--input",
            &track
        ])["ok"],
        true
    );
    let info = run(&["document", "info"])["result"].clone();
    let cuts = json_file(
        "cuts.json",
        serde_json::json!({
            "baseRevision":info["revision"],"baseChange":info["change"],
            "operations":[{"op":"delete","at":{"quote":"开场。"}}]
        }),
    );
    let preview = run(&["document", "patch", "--input", &cuts]);
    let plan = preview["result"]["plan"].as_str().unwrap();
    assert_eq!(
        run(&["document", "patch", "--input", &cuts, "--apply-plan", plan])["ok"],
        true
    );
    let info = run(&["document", "info"])["result"].clone();
    let revision = info["revision"].as_u64().unwrap().to_string();
    let selection = json_file(
        "selection.json",
        serde_json::json!({
            "baseRevision":info["revision"],"baseChange":info["change"],"at":{"quote":"重点。"}
        }),
    );

    for (index, args) in [
        vec![
            "timeline",
            "export",
            "--base-revision",
            &revision,
            "--start-us",
            "450000",
            "--end-us",
            "850000",
        ],
        vec![
            "timeline",
            "export",
            "--base-revision",
            &revision,
            "--input",
            &selection,
        ],
        vec![
            "timeline",
            "export",
            "--base-revision",
            &revision,
            "--stream",
            "0",
        ],
        vec![
            "document", "export", "--input", &selection, "--end-us", "850000",
        ],
        vec!["document", "export", "--input", &selection, "--source"],
        vec!["document", "export", "--base-revision", &revision],
    ]
    .into_iter()
    .enumerate()
    {
        let path = root.join(format!("must-not-exist-{index}.wav"));
        let mut args = args;
        args.extend(["--output", path.to_str().unwrap()]);
        let reply = run(&args);
        assert_eq!(reply["error"]["code"], "INVALID_ARGUMENT", "{reply}");
        assert!(!path.exists());
    }
    let whole = root.join("whole.wav");
    let excerpt = root.join("excerpt.wav");
    let timeline_clip = root.join("timeline.wav");
    let original = root.join("original.wav");
    let output = |args: &[&str], path: &Path, samples: u64| {
        let mut args = args.to_vec();
        args.extend(["--output", path.to_str().unwrap()]);
        let reply = run(&args);
        assert_eq!(reply["result"]["sampleCount"], samples, "{reply}");
        assert!(path.is_file());
    };
    output(
        &["timeline", "export", "--base-revision", &revision],
        &whole,
        84000,
    );
    output(
        &[
            "document",
            "export",
            "--input",
            &selection,
            "--project-id",
            info["projectId"].as_str().unwrap(),
        ],
        &excerpt,
        19200,
    );
    output(
        &[
            "timeline",
            "preview",
            "--base-revision",
            &revision,
            "--start-us",
            "450000",
            "--end-us",
            "850000",
        ],
        &timeline_clip,
        19200,
    );
    // The quote and the matching time range both use the edited main sequence.
    assert_eq!(
        std::fs::read(excerpt).unwrap(),
        std::fs::read(timeline_clip).unwrap()
    );
    output(
        &[
            "track",
            "preview",
            "--asset",
            "asset-1",
            "--stream",
            "0",
            "--start-us",
            "100000",
            "--end-us",
            "350000",
        ],
        &original,
        6000,
    );
}
