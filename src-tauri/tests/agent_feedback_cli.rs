#[path = "support/agent_paths.rs"]
mod agent_paths;
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

fn cli(home: &Path, codex: bool, args: &[&str]) -> Value {
    let mut command = Command::new(env!("CARGO_BIN_EXE_podcastctl"));
    command
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env("PODCAST_SPEECH_CONFIG", home.join("intentionally-absent"))
        .env_remove("CODEX_THREAD_ID")
        .args(args);
    if codex {
        command.env("CODEX_THREAD_ID", "synthetic-cli-test-identity");
    }
    let output = command.output().unwrap();
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(output.status.success(), reply["ok"] == true, "{reply}");
    reply
}

#[test]
fn actual_cli_quotes_and_queue_emit_a_pulse_but_reads_replays_and_failed_writes_do_not() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path().canonicalize().unwrap();
    let wav = root.join("fixture.wav");
    assert!(
        Command::new("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=1.2"])
            .arg(&wav)
            .status()
            .unwrap()
            .success()
    );
    let project = cli(
        &root,
        false,
        &[
            "project",
            "from-audio",
            "--input",
            wav.to_str().unwrap(),
            "--no-speech",
        ],
    );
    assert_eq!(project["ok"], true);
    let path = project["result"]["path"].as_str().unwrap();
    let id = project["result"]["projectId"].as_str().unwrap();
    let run = |args: &[&str]| {
        let mut flags = vec!["--project", path, "--project-id", id];
        flags.extend_from_slice(args);
        cli(&root, true, &flags)
    };
    let srt = root.join("subtitles.srt");
    fs::write(
        &srt,
        "1\n00:00:00,040 --> 00:00:00,350\n句子甲\n\n2\n00:00:00,420 --> 00:00:00,900\n句子乙\n",
    )
    .unwrap();
    assert_eq!(
        run(&[
            "track",
            "import-srt",
            "--asset",
            "asset-1",
            "--stream",
            "0",
            "--input",
            srt.to_str().unwrap()
        ])["ok"],
        true
    );

    let agent = root.join(agent_paths::path(".local/share/podcast-desktop/agent"));
    let pulse = agent.join("codex-write-pulse-development.json");
    let activity = agent.join("activity").join(id);
    let receipts = |command: &str| {
        fs::read_dir(&activity)
            .unwrap()
            .flatten()
            .filter_map(|entry| serde_json::from_slice::<Value>(&fs::read(entry.path()).ok()?).ok())
            .filter(|entry| entry["command"] == command)
            .collect::<Vec<_>>()
    };
    let info = run(&["document", "info"])["result"].clone();
    assert!(!pulse.exists());
    assert!(receipts("document info")[0].get("feedback").is_none());
    let input = root.join("organize.json");
    fs::write(
        &input,
        json!({
            "baseRevision":info["revision"],"baseChange":info["change"],
            "operations":[{"op":"add_mark","at":{"quote":"句子甲"},"kind":"quote"},
                          {"op":"add_mark","at":{"quote":"句子乙"},"kind":"quote"}]
        })
        .to_string(),
    )
    .unwrap();
    let edit = [
        "document",
        "organize",
        "--input",
        input.to_str().unwrap(),
        "--operation-id",
        "same-marker-operation",
    ];
    let first = run(&edit);
    assert_eq!(first["ok"], true, "{first}");
    let stamp = fs::metadata(&pulse).unwrap().modified().unwrap();
    assert_eq!(
        receipts("document organize")[0]["feedback"],
        json!({"kind":"quotes","count":2})
    );
    assert_eq!(run(&edit)["result"], first["result"]);
    assert_eq!(
        run(&["document", "organize", "--input", input.to_str().unwrap()])["ok"],
        false
    );
    assert_eq!(fs::metadata(&pulse).unwrap().modified().unwrap(), stamp);
    assert_eq!(
        receipts("document organize")
            .iter()
            .filter(|entry| entry["feedback"]["kind"] == "quotes")
            .count(),
        1
    );
    assert_eq!(run(&["mark", "find", "--type", "quote"])["ok"], true);
    assert_eq!(fs::metadata(&pulse).unwrap().modified().unwrap(), stamp);

    let fresh = cli(
        &root,
        false,
        &[
            "project",
            "from-audio",
            "--input",
            wav.to_str().unwrap(),
            "--name",
            "排队示例",
            "--no-speech",
        ],
    );
    let other = fresh["result"]["path"].as_str().unwrap();
    let enqueue = [
        "--project",
        other,
        "speech",
        "enqueue",
        "--asset",
        "asset-1",
        "--stream",
        "0",
    ];
    assert_eq!(cli(&root, true, &enqueue)["ok"], true);
    let queued = fs::metadata(&pulse).unwrap().modified().unwrap();
    assert!(queued > stamp);
    assert_eq!(cli(&root, true, &enqueue)["ok"], true);
    assert_eq!(fs::metadata(&pulse).unwrap().modified().unwrap(), queued);
    let repeated_intake = cli(
        &root,
        true,
        &[
            "project",
            "from-audio",
            "--input",
            wav.to_str().unwrap(),
            "--name",
            "排队示例",
        ],
    );
    assert_eq!(repeated_intake["result"]["reused"], true);
    assert_eq!(fs::metadata(&pulse).unwrap().modified().unwrap(), queued);
}

#[test]
fn reading_survives_updates_and_only_reports_changes_after_checkpoint() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path().canonicalize().unwrap();
    let wav = root.join("read.wav");
    assert!(
        Command::new("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=1.2"])
            .arg(&wav)
            .status()
            .unwrap()
            .success()
    );
    let created = cli(
        &root,
        false,
        &[
            "project",
            "from-audio",
            "--input",
            wav.to_str().unwrap(),
            "--no-speech",
        ],
    );
    let path = created["result"]["path"].as_str().unwrap();
    let run = |tail: &[&str]| {
        let mut args = vec!["--project", path];
        args.extend_from_slice(tail);
        cli(&root, true, &args)
    };
    let srt = root.join("read.srt");
    fs::write(
        &srt,
        "1\n00:00:00,040 --> 00:00:00,350\n句子甲\n\n2\n00:00:00,420 --> 00:00:00,900\n句子乙\n",
    )
    .unwrap();
    assert_eq!(
        run(&[
            "track",
            "import-srt",
            "--asset",
            "asset-1",
            "--stream",
            "0",
            "--input",
            srt.to_str().unwrap()
        ])["ok"],
        true
    );
    let first = run(&["agent", "read", "--max-chars", "2"]);
    assert_eq!(first["ok"], true, "{first}");
    let last = root.join(agent_paths::path(
        ".local/share/podcast-desktop/agent/work-development/latest",
    ));
    let page: Value = serde_json::from_slice(&fs::read(last).unwrap()).unwrap();
    let calls = fs::read_dir(root.join(agent_paths::path(
        ".local/share/podcast-desktop/agent/activity",
    )))
    .unwrap()
    .flatten()
    .flat_map(|entry| fs::read_dir(entry.path()).unwrap().flatten())
    .filter_map(|entry| serde_json::from_slice::<Value>(&fs::read(entry.path()).ok()?).ok())
    .find(|v| v["command"] == "agent read")
    .unwrap();
    assert_eq!(calls["location"]["paragraph"], 1);
    assert_eq!(calls["location"]["length"], 2);
    assert_eq!(calls["location"]["digest"].as_str().unwrap().len(), 64);
    assert!(!calls.to_string().contains("句子"));
    assert_eq!(page["position"], 2);
    assert_eq!(page["total"], first["result"]["totalChars"]);
    assert!(!page.to_string().contains("句子"));
    let id = first["result"]["id"].as_str().unwrap();
    let cursor = first["result"]["nextCursor"].as_str().unwrap();
    let latest = run(&["document", "info"]);
    let input = root.join("notes.json");
    fs::write(&input,json!({"baseRevision":latest["result"]["revision"],"baseChange":latest["result"]["change"],"at":{"quote":"句子乙"},"text":"句子丙"}).to_string()).unwrap();
    let edit = run(&["document", "correct", "--input", input.to_str().unwrap()]);
    assert_eq!(edit["ok"], true, "{edit}");
    let second = run(&["agent", "read", "--cursor", cursor]);
    assert_eq!(second["result"]["id"], id);
    assert!(
        second["result"]["paragraphs"].to_string().contains("乙"),
        "{second}"
    );
    fs::write(&input, r#"{"summary":"已读甲乙"}"#).unwrap();
    let save = [
        "agent",
        "read",
        "--stage",
        "save",
        "--id",
        id,
        "--input",
        input.to_str().unwrap(),
    ];
    assert_eq!(run(&save)["ok"], true);
    assert_eq!(
        run(&["agent", "read", "--stage", "status"])["result"]["notes"]["summary"],
        "已读甲乙"
    );
    let delta = run(&["agent", "read", "--after", id]);
    assert!(
        delta["result"]["paragraphs"].to_string().contains("丙"),
        "{delta}"
    );
    assert_eq!(run(&save)["ok"], false);
    assert_eq!(run(&["agent", "read", "--cursor", cursor])["ok"], false);
    let next = delta["result"]["id"].as_str().unwrap();
    assert_eq!(
        run(&[
            "agent",
            "read",
            "--stage",
            "save",
            "--id",
            next,
            "--input",
            input.to_str().unwrap()
        ])["ok"],
        true
    );
    assert_eq!(
        run(&["agent", "read", "--after", next])["result"]["charCount"],
        0
    );
    assert!(run(&["agent", "progress"])["result"]["notes"].is_null());
}

#[test]
fn work_has_a_stable_round_and_inspection_never_pulses() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path().canonicalize().unwrap();
    let run = |args: &[&str]| cli(&root, true, args);
    let start = run(&["agent", "work", "--stage", "reading"]);
    assert_eq!(start["ok"], true, "{start}");
    let id = start["result"]["id"].as_str().unwrap();
    let pulse = root.join(agent_paths::path(
        ".local/share/podcast-desktop/agent/codex-write-pulse-development.json",
    ));
    let before = fs::read(&pulse).unwrap();
    assert_eq!(
        run(&["agent", "work", "--id", id, "--stage", "analysis"])["ok"],
        true
    );
    assert_eq!(
        run(&["agent", "work", "--stage", "status"])["result"]["stage"],
        "analysis"
    );
    assert_eq!(fs::read(&pulse).unwrap(), before);
    assert_eq!(
        run(&["agent", "work", "--stage", "done", "--id", "wrong"])["ok"],
        false
    );
    assert_eq!(
        run(&["agent", "work", "--stage", "done", "--id", id])["ok"],
        true
    );
}

#[test]
fn direct_codex_document_read_is_visible_but_ordinary_cli_is_quiet() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path().canonicalize().unwrap();
    let file = root.join("empty.podedit");
    let path = file.to_str().unwrap();
    let create = cli(&root, false, &["--project", path, "project", "create"]);
    assert_eq!(create["ok"], true);
    let args = ["--project", path, "document", "read"];
    let marker = root.join(agent_paths::path(
        ".local/share/podcast-desktop/agent/codex-write-pulse-development.json",
    ));
    assert_eq!(cli(&root, false, &args)["ok"], true);
    assert!(!marker.exists());
    assert_eq!(cli(&root, true, &args)["ok"], true);
    assert!(marker.exists());
    let event: Value = serde_json::from_slice(
        &fs::read(marker.parent().unwrap().join("work-development/latest")).unwrap(),
    )
    .unwrap();
    assert_eq!(event["stage"], "read");
    assert!(event["count"].is_null());
    let args = ["--project", path, "document", "read", "--max-chars", "3000"];
    assert_eq!(cli(&root, true, &args)["ok"], true);
    let event: Value = serde_json::from_slice(
        &fs::read(marker.parent().unwrap().join("work-development/latest")).unwrap(),
    )
    .unwrap();
    assert_eq!(event["stage"], "read");
    assert_eq!(event["count"], 0);
}

#[test]
fn public_updates_default_on_and_remember_explicit_off() {
    let home = tempfile::tempdir().unwrap();
    for (stage, expected) in [
        ("status", true),
        ("off", false),
        ("status", false),
        ("on", true),
        ("status", true),
        ("off", false),
    ] {
        assert_eq!(
            cli(home.path(), false, &["agent", "updates", "--stage", stage])["result"]["enabled"],
            expected
        );
    }
}

#[test]
fn follow_is_separate_from_updates() {
    let home = tempfile::tempdir().unwrap();
    for (kind, stage, expected) in [
        ("follow", "status", false),
        ("follow", "on", true),
        ("updates", "status", true),
        ("follow", "off", false),
    ] {
        assert_eq!(
            cli(home.path(), false, &["agent", kind, "--stage", stage])["result"]["enabled"],
            expected
        );
    }
}
