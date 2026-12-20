//! Optional local mirror of public assistant updates. No transcript is persisted.
use super::{Paths, Result, io, skill_version::checked_directory, write_file};
use serde_json::Value;
use std::{
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const PREF: &str = "codex-updates";
pub(super) fn enabled(root: &Path) -> bool {
    preference(root, PREF)
}
fn preference(root: &Path, name: &str) -> bool {
    let path = root.join(name);
    match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => name == PREF,
        Ok(meta) if meta.is_file() && meta.len() == 1 => fs::read(path).is_ok_and(|v| v == b"1"),
        _ => false,
    }
}
pub fn setting(value: Option<bool>) -> Result<bool> {
    configure(PREF, value)
}
pub fn follow(value: Option<bool>) -> Result<bool> {
    configure("codex-follow", value)
}
fn configure(name: &str, value: Option<bool>) -> Result<bool> {
    let root = Paths::user()?.root;
    checked_directory(&root)?;
    if let Some(on) = value {
        fs::create_dir_all(&root).map_err(io)?;
        write_file(&root.join(name), |file| {
            std::io::Write::write_all(file, if on { b"1" } else { b"0" })
        })?;
    }
    Ok(preference(&root, name))
}

#[derive(Default)]
pub(super) struct Feed {
    pub turn: Option<String>,
    pub message: Option<String>,
    pub end: Option<&'static str>,
    path: Option<PathBuf>,
    offset: u64,
    partial: Vec<u8>,
    skip: bool,
}
impl Feed {
    fn line(&mut self, bytes: &[u8], at: u64) {
        // Do not deserialize tool payloads, user prompts or reasoning records.
        let Ok(line) = std::str::from_utf8(bytes) else {
            return;
        };
        if ![
            "task_started",
            "task_complete",
            "turn_aborted",
            "commentary",
        ]
        .iter()
        .any(|tag| line.contains(tag))
        {
            return;
        }
        let Ok(v) = serde_json::from_slice::<Value>(bytes) else {
            return;
        };
        let p = &v["payload"];
        match (v["type"].as_str(), p["type"].as_str()) {
            (Some("event_msg"), Some("task_started")) => {
                if p["started_at"].as_u64().is_some_and(|s| s <= at / 1000) {
                    self.turn = p["turn_id"].as_str().map(str::to_owned);
                    self.message = None;
                    self.end = None;
                } else {
                    self.path = None;
                }
            }
            (Some("event_msg"), Some(kind @ ("task_complete" | "turn_aborted")))
                if self.turn.is_some() && self.turn.as_deref() == p["turn_id"].as_str() =>
            {
                if p["completed_at"].as_u64().is_some_and(|s| s < at / 1000) {
                    self.turn = None;
                    self.message = None;
                    return;
                }
                self.end = Some(if kind == "task_complete" {
                    "done"
                } else {
                    "aborted"
                });
            }
            (Some("response_item"), Some("message"))
                if self.turn.is_some()
                    && self.end.is_none()
                    && p["role"] == "assistant"
                    && p["phase"] == "commentary" =>
            {
                let text = p["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|part| part["type"] == "output_text")
                    .filter_map(|part| part["text"].as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                if !text.trim().is_empty() {
                    self.message = Some(text.trim().chars().take(600).collect())
                }
            }
            _ => {}
        }
    }
    pub fn open(key: &str) -> Self {
        Self {
            path: super::debug::live_log(key),
            ..Self::default()
        }
    }
    pub fn update(&mut self, at: u64) -> Option<()> {
        let path = self.path.as_ref()?;
        let meta = fs::symlink_metadata(path).ok()?;
        if !meta.is_file() || meta.len() < self.offset {
            self.path = None;
            return None;
        }
        // Bound initial catch-up for long-lived threads. Without a task boundary
        // in this tail no message is eligible.
        if self.offset == 0 && meta.len() > 8 * 1024 * 1024 {
            self.offset = meta.len() - 8 * 1024 * 1024;
            self.skip = true;
        }
        if meta.len() == self.offset {
            return Some(());
        }
        let mut file = fs::File::open(path).ok()?;
        file.seek(SeekFrom::Start(self.offset)).ok()?;
        let mut bytes = Vec::new();
        file.take(1024 * 1024).read_to_end(&mut bytes).ok()?;
        self.offset += bytes.len() as u64;
        for part in bytes.split_inclusive(|c| *c == b'\n') {
            self.skip |= self.partial.len() + part.len() > 131072;
            if !self.skip {
                self.partial.extend_from_slice(part)
            }
            if part.ends_with(b"\n") {
                if !self.skip {
                    let line = std::mem::take(&mut self.partial);
                    self.line(&line, at);
                    self.path.as_ref()?;
                }
                self.partial.clear();
                self.skip = false;
            }
        }
        (self.offset >= meta.len()).then_some(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_records_do_not_leak_prior_turns() {
        use std::io::Write;
        let mut log = tempfile::NamedTempFile::new().unwrap();
        let mut feed = Feed {
            path: Some(log.path().into()),
            ..Default::default()
        };
        writeln!(log,r#"{{"type":"event_msg","payload":{{"type":"task_started","turn_id":"a","started_at":1}}}}"#).unwrap();
        writeln!(log,r#"{{"type":"event_msg","payload":{{"type":"task_complete","turn_id":"a","completed_at":2}}}}"#).unwrap();
        log.write_all(br#"{"type":"event_msg","payload":{"type":"task_started","turn_id":"b","started_at":3}}"#).unwrap();
        feed.update(3500).unwrap();
        assert!(feed.turn.is_none() && feed.end.is_none());
        writeln!(log).unwrap();
        feed.update(3500).unwrap();
        assert_eq!(feed.turn.as_deref(), Some("b"));
        writeln!(log,r#"{{"type":"event_msg","payload":{{"type":"task_complete","turn_id":"b","completed_at":4}}}}"#).unwrap();
        feed.update(3500).unwrap();
        assert_eq!(feed.end, Some("done"));
    }
    #[test]
    fn only_current_public_updates_survive() {
        let mut feed = Feed::default();
        feed.line(br#"{"type":"event_msg","payload":{"type":"task_started","turn_id":"one","started_at":1}}"#,2000);
        for phase in ["analysis", "final_answer", "commentary"] {
            let line = serde_json::json!({"type":"response_item","payload":{"type":"message","role":"assistant","phase":phase,"content":[{"type":"output_text","text":"公开更新"}]}});
            feed.line(line.to_string().as_bytes(), 2000);
            assert_eq!(feed.message.is_some(), phase == "commentary");
        }
        feed.line(
            br#"{"type":"event_msg","payload":{"type":"task_complete","turn_id":"other"}}"#,
            2000,
        );
        assert!(feed.end.is_none());
        feed.line(
            br#"{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"one"}}"#,
            2000,
        );
        assert_eq!(feed.end, Some("aborted"));
        feed.line(br#"{"type":"event_msg","payload":{"type":"task_started","turn_id":"two","started_at":5}}"#,2000);
        assert_eq!(feed.turn.as_deref(), Some("one"));
    }
}
