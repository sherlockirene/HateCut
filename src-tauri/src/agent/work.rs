//! Bounded local activity messages. Never send manuscript text or raw thread IDs.
use super::{
    Paths, foreground, hex, io, managed_lock, skill_version::checked_directory, write_file,
};
use crate::live::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Emitter;

const TTL: u64 = 180_000;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub(super) fn token() -> String {
    hex(&Sha256::digest(
        format!("{:?}-{}", SystemTime::now(), std::process::id()).as_bytes(),
    ))[..24]
        .to_string()
}
fn thread() -> Option<String> {
    let id = std::env::var("CODEX_THREAD_ID").ok()?;
    (!id.is_empty()).then(|| hex(&Sha256::digest(id.as_bytes())))
}
fn channel(root: &Path) -> PathBuf {
    root.join(if crate::distribution::PUBLIC {
        "work-public"
    } else {
        "work-development"
    })
}

#[derive(Serialize, Deserialize, Clone)]
pub(crate) struct Event {
    id: String,
    stage: String,
    at: u64,
    count: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    position: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    total: Option<u64>,
}
fn read(path: &Path) -> Option<Event> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 1024 {
        return None;
    }
    let event: Event = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    (now().checked_sub(event.at)? < TTL).then_some(event)
}
fn save(path: &Path, event: &Event) -> Result<()> {
    let mut event = event.clone();
    if path.ends_with("latest") {
        event.key = thread();
    }
    write_file(path, |out| {
        serde_json::to_writer(out, &event).map_err(std::io::Error::other)
    })
}
fn folder() -> Result<PathBuf> {
    let dir = channel(&Paths::user()?.root);
    checked_directory(&dir)?;
    fs::create_dir_all(&dir).map_err(io)?;
    Ok(dir)
}
fn ended(stage: &str) -> bool {
    matches!(stage, "done" | "failed" | "waiting" | "aborted")
}
pub(crate) fn active() -> bool {
    thread()
        .and_then(|key| read(&folder().ok()?.join(key)))
        .is_some_and(|event| !ended(&event.stage))
}

pub fn stage(stage: &str, id: Option<&str>) -> Result<Value> {
    if stage == "status" {
        let root = Paths::user()?.root;
        let dir = channel(&root);
        checked_directory(&dir)?;
        let event = thread().and_then(|key| read(&dir.join(key)));
        let mut state = event
            .as_ref()
            .map(|event| json!(event))
            .unwrap_or(json!({"stage":"idle"}));
        let observed = foreground::observation(&root);
        if event.as_ref().is_some_and(|e| observed["round"] == e.id) {
            state["window"] = observed;
        }
        return Ok(state);
    }
    let key =
        thread().ok_or_else(|| Error::new("INVALID_ARGUMENT", "工作阶段需要 Codex 会话。"))?;
    if !matches!(
        stage,
        "reading"
            | "analysis"
            | "selection"
            | "organize"
            | "editing"
            | "saving"
            | "waiting"
            | "done"
            | "failed"
    ) {
        return Err(Error::new("INVALID_ARGUMENT", "不支持这个工作阶段。"));
    }
    let dir = folder()?;
    let _lock = managed_lock(&dir.join("round.lock"))?;
    let path = dir.join(key);
    if let Some(id) = id {
        if !read(&path).is_some_and(|e| e.id == id && !ended(&e.stage)) {
            return Err(Error::new("STALE_WORK", "工作轮次已结束或被替换。"));
        }
    } else if ended(stage) {
        return Err(Error::new("INVALID_ARGUMENT", "结束工作需提供轮次 ID。"));
    }
    let event = Event {
        id: id.map(str::to_owned).unwrap_or_else(token),
        at: now(),
        stage: stage.into(),
        count: None,
        key: None,
        position: None,
        total: None,
    };
    save(&path, &event)?;
    save(&dir.join("latest"), &event)?;
    if id.is_none() {
        foreground::new_round(&event.id);
    }
    Ok(json!(event))
}

pub(super) fn committed(stage: &str, count: Option<u64>) {
    let Some(key) = thread() else { return };
    let Ok(dir) = folder() else { return };
    let Ok(_lock) = managed_lock(&dir.join("round.lock")) else {
        return;
    };
    let path = dir.join(key);
    let Some(mut event) = read(&path).filter(|e| !ended(&e.stage)) else {
        return;
    };
    event.at = now();
    let _ = save(&path, &event);
    event.stage = stage.into();
    event.count = count;
    let _ = save(&dir.join("latest"), &event);
}

pub struct Task {
    dir: PathBuf,
    event: Event,
    explicit: bool,
}
impl Task {
    pub fn start(stage: &str) -> Option<Self> {
        let key = thread()?;
        let dir = folder().ok()?;
        let _lock = managed_lock(&dir.join("round.lock")).ok()?;
        let mut current = read(&dir.join(&key)).filter(|e| !ended(&e.stage));
        if let Some(round) = &mut current {
            round.at = now();
            save(&dir.join(&key), round).ok()?;
        }
        let explicit = current.is_some();
        let event = Event {
            id: current.map(|e| e.id).unwrap_or_else(token),
            at: now(),
            stage: stage.into(),
            count: None,
            key: None,
            position: None,
            total: None,
        };
        save(&dir.join("latest"), &event).ok()?;
        if !explicit {
            foreground::pulse();
        }
        Some(Self {
            dir,
            event,
            explicit,
        })
    }
    pub fn finish_read(mut self, result: Option<&Value>) {
        let Some(doc) = result else {
            let reason = if self.explicit { "retry" } else { "failed" };
            return self.finish(reason, None);
        };
        if let Some(total) = doc["totalChars"].as_u64() {
            let position = match doc["nextCursor"].as_str() {
                None => Some(total),
                Some(cursor) => cursor.rsplit('.').next().and_then(|v| v.parse().ok()),
            };
            self.event.position = position.filter(|v| *v <= total);
            self.event.total = Some(total);
        }
        self.finish("read", doc["charCount"].as_u64());
    }
    pub fn finish(mut self, stage: &str, count: Option<u64>) {
        let Ok(_lock) = managed_lock(&self.dir.join("round.lock")) else {
            return;
        };
        let path = self.dir.join("latest");
        if !read(&path).is_some_and(|event| event.id == self.event.id && event.at == self.event.at)
        {
            return;
        }
        self.event.at = now();
        self.event.stage = stage.into();
        self.event.count = count;
        if self.explicit && stage == "read" {
            self.event.stage = "page".into();
        }
        let _ = save(&path, &self.event);
    }
}

// A desktop lifecycle receipt can arrive after another CLI process has
// started a new round. Close only the matching persisted round under lock.
fn close_round(root: &Path, event: &Event, end: &str) {
    let Some(key) = event
        .key
        .as_ref()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    else {
        return;
    };
    let dir = channel(root);
    let Ok(_lock) = managed_lock(&dir.join("round.lock")) else {
        return;
    };
    let path = dir.join(key);
    if let Some(mut round) = read(&path).filter(|r| r.id == event.id && !ended(&r.stage)) {
        round.stage = end.into();
        round.at = now();
        let _ = save(&path, &round);
    }
}

#[derive(Default)]
pub(super) struct Observer {
    modified: Option<SystemTime>,
    current: Option<Event>,
    feed: Option<super::commentary::Feed>,
    sent: Option<Value>,
    anchor: u64,
}
impl Observer {
    pub fn poll(&mut self, root: &Path, since: u64) -> Option<Value> {
        let path = channel(root).join("latest");
        let modified = fs::symlink_metadata(&path).ok()?.modified().ok()?;
        let changed = self.modified != Some(modified);
        if changed {
            let event = read(&path).filter(|e| e.at >= since)?;
            self.modified = Some(modified);
            if !self.current.as_ref().is_some_and(|old| old.id == event.id) {
                self.anchor = event.at;
                self.feed = None;
                if super::commentary::enabled(root)
                    && let Some(key) = &event.key
                {
                    self.feed = Some(super::commentary::Feed::open(key));
                }
            }
            self.current = Some(event);
        }
        let event = self.current.as_ref()?;
        if !changed && self.feed.is_none() {
            return None;
        }
        if now().saturating_sub(event.at) > 3_600_000 {
            self.feed = None;
            return None;
        }
        let mut value = json!(event);
        value.as_object_mut()?.remove("key");
        value["commentary"] = Value::Null;
        if !super::commentary::enabled(root) {
            self.feed = None;
        }
        if let Some(feed) = &mut self.feed {
            if feed.update(self.anchor).is_none() {
                if !changed {
                    return None;
                }
            } else if feed.turn.is_some() {
                if let Some(end) = feed.end {
                    if !matches!(event.stage.as_str(), "failed" | "waiting") {
                        close_round(root, event, end);
                        value["stage"] = json!(end);
                    }
                } else if !ended(&event.stage) {
                    value["commentary"] = json!(feed.message);
                    value["live"] = json!(true);
                }
            }
        }
        if matches!(
            value["stage"].as_str(),
            Some("done" | "failed" | "aborted" | "waiting")
        ) {
            self.feed = None;
        }
        if self.sent.as_ref() == Some(&value) {
            return None;
        }
        self.sent = Some(value.clone());
        value["at"] = json!(now());
        Some(value)
    }
}
pub(super) fn observe<R: tauri::Runtime>(app: tauri::AppHandle<R>, root: PathBuf, since: u64) {
    std::thread::spawn(move || {
        let mut observer = Observer::default();
        loop {
            std::thread::sleep(std::time::Duration::from_millis(280));
            if let Some(value) = observer.poll(&root, since) {
                let _ = app.emit("codex-work", value);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn local_public_progress_and_end_without_explicit_done() {
        const ACTOR: &str = "HATECUT_TEST_PROGRESS_HOME";
        let Some(home) = std::env::var_os(ACTOR) else {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().canonicalize().unwrap();
            assert!(
                std::process::Command::new(std::env::current_exe().unwrap())
                    .env(ACTOR, &root)
                    .env("HOME", &root)
                    .env("CODEX_HOME", root.join(".codex"))
                    .env("CODEX_THREAD_ID", "11111111-2222-3333-4444-555555555555")
                    .args([
                        "--exact",
                        "agent::work::tests::local_public_progress_and_end_without_explicit_done"
                    ])
                    .status()
                    .unwrap()
                    .success()
            );
            assert!(root.join("passed").exists());
            return;
        };
        let home = PathBuf::from(home);
        assert_eq!(std::env::home_dir().unwrap(), home);
        let root = Paths::user().unwrap().root;
        let logs = home.join(".codex/sessions/2026/12/20");
        fs::create_dir_all(&logs).unwrap();
        let mut log =
            fs::File::create(logs.join("rollout-test-11111111-2222-3333-4444-555555555555.jsonl"))
                .unwrap();
        let mut observer = Observer::default();
        super::super::commentary::setting(Some(true)).unwrap();
        for turn in ["a", "b"] {
            writeln!(log,"{}",json!({"type":"event_msg","payload":{"type":"task_started","turn_id":turn,"started_at":now()/1000}})).unwrap();
            let start = stage("reading", None).unwrap();
            let id = start["id"].as_str().unwrap();
            assert_eq!(observer.poll(&root, 0).unwrap()["live"], true);
            writeln!(log,"{}",json!({"type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"梳理线索"}]}})).unwrap();
            let update = observer.poll(&root, 0).unwrap();
            assert_eq!(update["commentary"], "梳理线索");
            assert!(update.get("key").is_none());
            assert!(observer.poll(&root, 0).is_none());
            if turn == "a" {
                writeln!(log,"{}",json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":turn,"completed_at":now()/1000}})).unwrap();
                assert_eq!(observer.poll(&root, 0).unwrap()["stage"], "done");
                assert_eq!(stage("status", None).unwrap()["stage"], "done");
                assert!(!active());
            } else {
                super::super::commentary::setting(Some(false)).unwrap();
                let cleared = observer.poll(&root, 0).unwrap();
                assert_eq!(cleared.get("commentary"), Some(&Value::Null));
                assert_eq!(cleared["id"], id);
            }
        }
        fs::write(home.join("passed"), b"").unwrap();
    }
}
