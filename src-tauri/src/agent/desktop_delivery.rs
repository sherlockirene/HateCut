//! Short-lived, per-instance mailbox. The desktop owns a lease while running.
//! The CLI owns (and removes) each request directory, including late replies.
use super::{
    Paths,
    skill_version::checked_directory,
    speech_handoff::{self, PreparedProject},
};
use crate::live::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Serialize, Deserialize)]
enum Message {
    Carrier(String),
    Deleted { path: PathBuf, codex: bool },
}

fn root() -> Option<PathBuf> {
    let path = Paths::user()
        .ok()?
        .root
        .join(if crate::distribution::PUBLIC {
            "desktop-public"
        } else {
            "desktop-development"
        });
    checked_directory(&path).ok()?;
    Some(path)
}

fn write(dir: &Path, name: &str, value: &impl Serialize) -> Option<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(dir).ok()?;
    tmp.write_all(&serde_json::to_vec(value).ok()?).ok()?;
    tmp.persist_noclobber(dir.join(name)).ok()?;
    Some(())
}

use crate::storage::open_regular;

fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file()
        || meta.len() > 16384
        || meta.modified().ok()?.elapsed().ok()? > Duration::from_secs(5)
    {
        return None;
    }
    let mut bytes = vec![];
    open_regular(path, File::options().read(true))
        .ok()?
        .take(16385)
        .read_to_end(&mut bytes)
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn send(message: Message, deadline: Instant) -> Option<Value> {
    let root = root()?;
    let active = root.join("live");
    if !fs::symlink_metadata(&active).ok()?.is_file() {
        return None;
    }
    let lease = open_regular(&active, File::options().read(true)).ok()?;
    if !matches!(lease.try_lock_shared(), Err(fs::TryLockError::WouldBlock)) {
        return None;
    }
    let dir = tempfile::Builder::new()
        .prefix("request-")
        .rand_bytes(6)
        .tempdir_in(root)
        .ok()?;
    write(dir.path(), "ready", &message)?;
    while Instant::now() < deadline {
        if let Some(reply) = read(&dir.path().join("reply")) {
            return Some(reply);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Some(json!({"delivery":if dir.path().join("accepted").exists() {"received"}else{"timeout"}}))
}

pub(super) fn send_carrier(path: &Path, deadline: Instant) -> Option<Value> {
    send(
        Message::Carrier(path.file_name()?.to_str()?.into()),
        deadline,
    )
}

pub fn report_deleted(path: &Path) {
    if path.is_absolute() {
        let _ = send(
            Message::Deleted {
                path: path.to_owned(),
                codex: std::env::var_os("CODEX_THREAD_ID").is_some_and(|value| !value.is_empty()),
            },
            Instant::now() + Duration::from_millis(900),
        );
    }
}

pub(crate) struct Inbox {
    root: PathBuf,
    _lease: File,
}
impl Inbox {
    pub(crate) fn start() -> Option<Self> {
        let root = root()?;
        fs::create_dir_all(&root).ok()?;
        let mut options = File::options();
        options.create(true).write(true).truncate(false);
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let lease = open_regular(&root.join("live"), &mut options).ok()?;
        lease.try_lock().ok()?;
        Some(Self {
            root,
            _lease: lease,
        })
    }

    pub(crate) fn poll<R: tauri::Runtime>(&self, app: &tauri::AppHandle<R>) {
        let Ok(items) = fs::read_dir(&self.root) else {
            return;
        };
        for item in items.flatten() {
            let dir = item.path();
            let Some(ticket) = dir
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|s| valid_ticket(s))
            else {
                continue;
            };
            if !dir.join("ready").exists() || checked_directory(&dir).is_err() {
                continue;
            }
            let Some(message) = read::<Message>(&dir.join("ready")) else {
                continue;
            };
            if fs::rename(dir.join("ready"), dir.join("claimed")).is_err() {
                continue;
            }
            let handle = app.clone();
            let ticket = ticket.to_owned();
            tauri::async_runtime::spawn_blocking(move || match receive(message) {
                Ok(Some(mut project)) => {
                    project.ticket = Some(ticket);
                    let _ = write(&dir, "accepted", &!project.deleted);
                    crate::desktop::project_commands::enqueue(&handle, project);
                }
                Ok(None) => {
                    let _ = write(&dir, "reply", &json!({"delivery":"received"}));
                }
                Err(e) => {
                    let _ = write(&dir, "reply", &json!({"delivery":"rejected","code":e.code}));
                }
            });
        }
    }
}

fn valid_ticket(s: &str) -> bool {
    s.strip_prefix("request-")
        .is_some_and(|id| id.len() == 6 && id.bytes().all(|b| b.is_ascii_alphanumeric()))
}

fn receive(message: Message) -> Result<Option<PreparedProject>> {
    match message {
        Message::Carrier(name) => speech_handoff::accept_local(&name),
        Message::Deleted { path, codex } => speech_handoff::deleted(path, codex).map(Some),
    }
}

pub(crate) fn reply(ticket: &str, opened: bool, halo_active: bool, window: Value) {
    if !valid_ticket(ticket) {
        return;
    }
    let Some(dir) = root().map(|p| p.join(ticket)) else {
        return;
    };
    if checked_directory(&dir).is_ok()
        && let Some(registered) = read::<bool>(&dir.join("accepted"))
    {
        let _ = write(
            &dir,
            "reply",
            &json!({
              "delivery": "received",
              "projectRegistered": registered,
              "projectOpened": opened,
              "haloActive": halo_active,
              "windowFocused": window["focused"],
              "window":window
            }),
        );
    }
}
