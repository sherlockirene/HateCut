use super::*;
use crate::desktop::project_commands::{
    PendingProject, open_event, project_take_open, project_take_prepared,
};
use std::{process::Child, thread::sleep};
use tauri::{
    Manager,
    test::{mock_builder, mock_context, noop_assets},
};

const BRIDGE: &str = r#"
import json, os, pathlib, sys, time
root = pathlib.Path(os.environ["HOME"])
for line in sys.stdin:
    job = json.loads(line)
    if job["op"] == "transcribe":
        assert pathlib.Path(job["audio"]).is_file()
        with (root / "claims").open("a") as claims:
            claims.write("asr\n")
        deadline = time.monotonic() + 25
        while not (root / "finish").exists() and time.monotonic() < deadline:
            time.sleep(.02)
        assert (root / "finish").exists()
        result = [{"text":"合成语音","startMs":20,"endMs":170}]
    else:
        result = [{"text":word,"startMs":20*i,"endMs":20*(i+1)} for i,word in enumerate(job["units"])]
    print(json.dumps({"items":result}), flush=True)
"#;

fn wait<T>(mut ready: impl FnMut() -> Option<T>) -> T {
    let until = Instant::now() + Duration::from_secs(25);
    loop {
        if let Some(value) = ready() {
            return value;
        }
        assert!(Instant::now() < until, "synthetic handoff timed out");
        sleep(Duration::from_millis(20));
    }
}

fn child(root: &Path, mode: &str) -> Child {
    Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "agent::speech_handoff::tests::isolated_actor",
            "--ignored",
            "--nocapture",
        ])
        .env("HOME", root)
        .env("USERPROFILE", root)
        .env("PODCAST_SPEECH_CONFIG", root.join("profile.json"))
        .env("HATECUT_HANDOFF_TEST_ACTOR", mode)
        .spawn()
        .unwrap()
}

struct Actors(Vec<Child>);
impl Drop for Actors {
    fn drop(&mut self) {
        for child in &mut self.0 {
            if child.try_wait().ok().flatten().is_none() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

#[test]
fn desktop_open_dispatch_keeps_transcribing_after_sender_exits() {
    if crate::components::dev_borrow::ENABLED {
        // Dev borrowed provider intentionally rejects an explicit worker profile.
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let adapter = root.join("worker.py");
    fs::write(&adapter, BRIDGE).unwrap();
    fs::write(
        root.join("profile.json"),
        json!({
            "transcribe":{"program":"python3","args":[adapter],"model":"synthetic-asr"},
            "align":{"program":"python3","args":[adapter],"model":"synthetic-align"}
        })
        .to_string(),
    )
    .unwrap();
    let audio = root.join("synthetic.wav");
    assert!(
        Command::new("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=0.45"])
            .arg(&audio)
            .status()
            .unwrap()
            .success()
    );
    let store = Store::create_empty(&root.join("target.podedit")).unwrap();
    let asset = store.add_asset(&audio, None).unwrap();
    store
        .speech_enqueue(&asset.id, asset.media.primary_stream_index)
        .unwrap();
    Store::create_empty(&root.join("other.podedit")).unwrap();

    let mut actors = Actors(vec![child(&root, "desktop"), child(&root, "sender")]);
    assert!(wait(|| actors.0[1].try_wait().unwrap()).success());
    // The sender has already exited, but the desktop model request is still blocked.
    wait(|| root.join("claims").exists().then_some(()));
    assert_eq!(store.speech_handoff_state().unwrap(), HandoffState::Started);
    assert_eq!(fs::read_to_string(root.join("claims")).unwrap(), "asr\n");
    fs::write(root.join("finish"), "").unwrap();
    assert!(wait(|| actors.0[0].try_wait().unwrap()).success());
    assert_eq!(store.speech_handoff_state().unwrap(), HandoffState::Ready);
    assert_eq!(store.manuscript_info().unwrap()["charCount"], 4);
    let json = String::from_utf8(store.timeline_document_json().unwrap()).unwrap();
    assert!("合成语音".chars().all(|c| json.contains(c)));
    assert_eq!(fs::read_to_string(root.join("claims")).unwrap(), "asr\n");
    assert_eq!(
        fs::read_dir(
            crate::agent::integration_paths(&root)
                .0
                .join("speech-handoffs")
        )
        .unwrap()
        .count(),
        0
    );
}

#[test]
#[ignore = "started by the isolated two-process test, not run against a real desktop"]
fn isolated_actor() {
    let mode = std::env::var("HATECUT_HANDOFF_TEST_ACTOR").expect("isolated actor mode");
    let root = std::env::home_dir().unwrap();
    if mode == "inbox" {
        return inbox_actor(&root);
    }
    let project = root.join("target.podedit");
    let store = Store::open(&project).unwrap();
    if mode == "sender" {
        let request = Request {
            path: project.clone(),
            project_id: identity(&project).unwrap(),
            show: None,
        };
        let receipt = deliver(&request, &store, |carrier, _| {
            super::super::write_file(&root.join("delivery"), |f| {
                f.write_all(carrier.as_os_str().as_encoded_bytes())
            })
            .unwrap();
            true
        })
        .unwrap();
        assert!(
            matches!(receipt["state"].as_str(), Some("started" | "queued")),
            "{receipt}"
        );
        return;
    }
    assert_eq!(mode, "desktop");
    let app = mock_builder()
        .enable_macos_default_menu(false)
        .manage(PendingProject::default())
        .build(mock_context(noop_assets()))
        .unwrap();
    let other = root.join("other.podedit");
    let other_serial = background::open(&other, "main").unwrap();
    let request = Request {
        path: project.clone(),
        project_id: identity(&project).unwrap(),
        show: None,
    };
    let no_app = deliver(&request, &store, |_, _| false).unwrap();
    assert_eq!(no_app["state"], "queued");
    let wrong = request_file(&Request {
        path: project,
        project_id: "wrong".into(),
        show: None,
    })
    .unwrap();
    assert_eq!(accept(wrong.path()).unwrap_err().code, "PROJECT_CHANGED");
    let caller = Request {
        path: root.join("target.podedit"),
        project_id: identity(&root.join("target.podedit")).unwrap(),
        show: Some(ShowProject {
            transcribe: true,
            codex: true,
        }),
    };
    let marker = request_file(&caller).unwrap();
    open_event(app.handle(), marker.path().to_owned());
    let ready = wait(|| {
        let projects = project_take_prepared(app.state());
        (!projects.is_empty()).then_some(projects)
    });
    let record = serde_json::to_value(&ready[0]).unwrap();
    assert_eq!(record["path"], json!(caller.path));
    assert_eq!(record["startSpeech"], true, "{record}");
    assert_eq!(record["state"], "queued");
    assert!(project_take_open(app.state()).is_none());
    // The sender can still hold the SQLite writer lock here. Use the same
    // bounded busy retry as production, but still require exactly Queued.
    assert_eq!(checked_state(&store).unwrap(), HandoffState::Queued);
    let carrier = wait(|| fs::read_to_string(root.join("delivery")).ok());
    let carrier = PathBuf::from(carrier);
    open_event(app.handle(), carrier.clone());
    open_event(app.handle(), carrier); // Duplicate platform callback.
    wait(|| {
        (store.speech_handoff_state().ok() == Some(HandoffState::Ready)
            && store.speech_pending().ok() == Some(false))
        .then_some(())
    });
    assert!(
        background::acquire(&other, "main", other_serial).is_ok(),
        "other editor was replaced"
    );
    assert!(
        project_take_open(app.state()).is_none(),
        "handoff became a normal document open"
    );
}

#[test]
fn running_desktop_acknowledges_audio_and_filters_late_deletion() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    assert!(child(&root, "inbox").wait().unwrap().success());
}

fn inbox_actor(root: &Path) {
    use crate::agent::desktop_delivery::{Inbox, reply, report_deleted};
    let app = mock_builder()
        .enable_macos_default_menu(false)
        .manage(PendingProject::default())
        .build(mock_context(noop_assets()))
        .unwrap();
    let inbox = Inbox::start().unwrap();
    let audio = root.join("episode.wav");
    assert!(
        Command::new("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", "sine=duration=0.3"])
            .arg(&audio)
            .status()
            .unwrap()
            .success()
    );
    let send = std::thread::spawn(move || from_audio(&audio, None, None, false).unwrap());
    let entry = wait(|| {
        inbox.poll(app.handle());
        project_take_prepared(app.state()).pop()
    });
    assert!(!entry.start_speech && !entry.deleted);
    reply(
        entry.ticket.as_deref().unwrap(),
        true,
        true,
        json!({"focused":true,"frontmost":false}),
    );
    let receipt = send.join().unwrap();
    assert_eq!(receipt["desktopNotified"], true, "{receipt}");
    assert_eq!(receipt["desktop"]["projectOpened"], true);
    assert_eq!(receipt["desktop"]["haloActive"], true);
    assert_eq!(receipt["desktop"]["windowFocused"], true);
    assert_eq!(receipt["desktop"]["window"]["frontmost"], false);
    assert_eq!(receipt["desktop"]["projectRegistered"], true);
    let file = entry.path;
    let stale = root.join("gone.podedit");
    let late = deleted(stale.clone(), true).unwrap();
    Store::create_empty(&stale).unwrap();
    crate::desktop::project_commands::enqueue(app.handle(), late);
    assert!(project_take_prepared(app.state()).is_empty());
    fs::rename(&file, root.join("old.podedit")).unwrap();
    let original = file.clone();
    let removal = std::thread::spawn(move || report_deleted(&original));
    let event = wait(|| {
        inbox.poll(app.handle());
        project_take_prepared(app.state()).pop()
    });
    assert!(event.deleted);
    assert_eq!(event.path, file);
    reply(event.ticket.as_deref().unwrap(), false, true, Value::Null);
    removal.join().unwrap();
    assert!(accept_local("../outside").is_err());
    let until = Instant::now() + Duration::from_millis(35);
    let timeout =
        super::super::desktop_delivery::send_carrier(Path::new("missing"), until).unwrap();
    assert_eq!(timeout["delivery"], "timeout");
}
