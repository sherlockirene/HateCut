#[path = "support/agent_paths.rs"]
mod agent_paths;
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

fn cli(home: &Path, args: &[&str]) -> Value {
    let reply = Command::new(env!("CARGO_BIN_EXE_podcastctl"))
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env(
            "PODCAST_SPEECH_CONFIG",
            home.join("intentionally-absent-config"),
        )
        .args(args)
        .output()
        .unwrap();
    let value: Value = serde_json::from_slice(&reply.stdout).unwrap();
    assert_eq!(reply.status.success(), value["ok"] == true, "{value}");
    value
}

#[test]
fn audio_creation_only_then_guarded_handoff_keeps_a_single_speech_queue() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let audio = home.join("synthetic.wav");
    let ingest = home.join("media.json");
    let output = Command::new("ffmpeg")
        .args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=0.35"])
        .arg(&audio)
        .output()
        .unwrap();
    assert!(output.status.success());
    fs::write(&ingest, json!([{"input": audio}]).to_string()).unwrap();

    let created = cli(
        &home,
        &[
            "project",
            "create",
            "--output",
            home.to_str().unwrap(),
            "--name",
            "Synthetic",
        ],
    );
    let project = created["result"]["path"]
        .as_str()
        .expect("canonical project path");
    let identity = created["result"]["projectId"]
        .as_str()
        .expect("explicit project identity");
    let run = |args: &[&str]| {
        let mut argv = vec!["--project", project];
        argv.extend(args);
        cli(&home, &argv)
    };
    assert_eq!(
        run(&[
            "project",
            "ingest",
            "--apply",
            "--no-speech",
            "--input",
            ingest.to_str().unwrap(),
            "--project-id",
            identity
        ])["ok"],
        true
    );
    let initial = run(&["speech", "status"]);
    assert_eq!(initial["result"], json!([]));
    assert_eq!(
        run(&["speech", "handoff"])["error"]["code"],
        "ARGUMENT_REQUIRED"
    );
    assert_eq!(
        run(&["speech", "handoff", "--project-id", "other"])["error"]["code"],
        "PROJECT_CHANGED"
    );
    assert_eq!(run(&["speech", "status"]), initial);

    let handoff = || run(&["speech", "handoff", "--project-id", identity]);
    let missing = handoff();
    assert_eq!(missing["result"]["state"], "missingModels", "{missing}");
    assert_eq!(missing["result"]["path"], project);
    assert_eq!(missing["result"]["projectId"], identity);
    assert_eq!(
        run(&["document", "info"])["result"]["transcriptionState"],
        "queued"
    );
    let queued = run(&["speech", "status"]);
    assert_eq!(queued["result"][0]["transcription"]["queued"], 1);
    assert_eq!(handoff()["result"]["state"], "missingModels");
    assert_eq!(run(&["speech", "status"]), queued);
    assert!(
        !home
            .join(agent_paths::path(
                ".local/share/podcast-desktop/agent/speech-handoffs"
            ))
            .exists()
    );
}

#[test]
fn single_audio_intake_keeps_only_primary_mix_and_reuses_the_same_project() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let source = home.join("叙事.mkv");
    assert!(
        Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=0.35",
                "-map",
                "0:a",
                "-map",
                "0:a",
                "-map",
                "0:a",
                "-c:a",
                "pcm_s16le",
                "-metadata:s:a:0",
                "title=混音",
                "-metadata:s:a:1",
                "title=主持",
                "-metadata:s:a:2",
                "title=来宾",
                "-disposition:a:0",
                "0",
                "-disposition:a:1",
                "default",
            ])
            .arg(&source)
            .status()
            .unwrap()
            .success()
    );
    let argv = ["project", "from-audio", "--input", source.to_str().unwrap()];
    let prepared = cli(&home, &argv);
    assert_eq!(prepared["ok"], true, "{prepared}");
    let target = prepared["result"]["path"].as_str().unwrap();
    assert_eq!(prepared["result"]["state"], "missingModels");
    assert_eq!(prepared["result"]["reused"], false);
    assert_eq!(prepared["result"]["desktop"]["delivery"], "unavailable");
    let inspect = |group, name| cli(&home, &["--project", target, group, name])["result"].clone();
    let assets = inspect("asset", "list");
    assert_eq!(assets["assets"].as_array().unwrap().len(), 1);
    assert_eq!(assets["assets"][0]["media"]["primaryStreamIndex"], 0);
    let jobs = inspect("speech", "status");
    assert_eq!(jobs.as_array().unwrap().len(), 1);
    assert_eq!(jobs[0]["stream"], 0);
    assert_eq!(jobs[0]["transcription"]["queued"], 1);
    let reused = cli(&home, &argv);
    assert_eq!(
        reused["result"]["projectId"],
        prepared["result"]["projectId"]
    );
    assert_eq!(reused["result"]["reused"], true);
    assert_eq!(inspect("speech", "status"), jobs);
    let held = cli(
        &home,
        &[
            "project",
            "from-audio",
            "--input",
            source.to_str().unwrap(),
            "--name",
            "仅导入",
            "--no-speech",
        ],
    );
    assert_eq!(held["result"]["state"], "notRequested");
    let path = held["result"]["path"].as_str().unwrap();
    assert_eq!(
        cli(&home, &["--project", path, "speech", "status"])["result"],
        json!([])
    );
    let other = home.join("other.mkv");
    fs::copy(&source, &other).unwrap();
    assert_eq!(
        cli(
            &home,
            &[
                "project",
                "from-audio",
                "--input",
                other.to_str().unwrap(),
                "--name",
                "仅导入"
            ]
        )["error"]["code"],
        "PROJECT_FOLDER_EXISTS"
    );
}

#[test]
fn custom_processing_is_persistent_and_does_not_override_reused_projects() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let audio = home.join("plan.wav");
    assert!(
        Command::new("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=0.25"])
            .arg(&audio)
            .status()
            .unwrap()
            .success()
    );
    let mut plan = json!({"transcribe":false,"align":false,"punctuate":false,"fillers":false,"pauses":false,"enhance":false,"repeats":false});
    let create = |input: &Value| {
        cli(
            &home,
            &[
                "project",
                "from-audio",
                "--input",
                audio.to_str().unwrap(),
                "--processing",
                &input.to_string(),
            ],
        )
    };
    let first = create(&plan);
    let path = first["result"]["path"].as_str().unwrap();
    let speech = |op| cli(&home, &["--project", path, "speech", op])["result"].clone();
    assert_eq!(speech("plan")["plan"], plan);
    speech("prepare");
    assert_eq!(speech("status"), json!([]));
    assert_eq!(create(&plan)["result"]["reused"], true);
    plan["align"] = true.into();
    assert_eq!(create(&plan)["error"]["code"], "INVALID_ARGUMENT");
    plan["transcribe"] = true.into();
    assert_eq!(create(&plan)["error"]["code"], "VERSION_CONFLICT");
    assert_eq!(speech("plan")["phase"], "off");
    assert_eq!(speech("supplement")[0]["queued"], 1);
    assert_eq!(speech("supplement")[0]["queued"], 1);
    assert_eq!(speech("plan")["phase"], "off");
}
