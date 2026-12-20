//! One short-lived pulse for the already-running app. Never launch a process
//! or let the CLI wait on an application window.
use super::{Paths, Result, fs, io, skill_version::checked_directory, write_file};
use crate::live::Error;
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

const BURST_MS: u64 = 6_000;
const FRESH_MS: u64 = 3_000;
const PREF: &str = "codex-foreground.json";
const PULSE: &str = if crate::distribution::PUBLIC {
    "codex-write-pulse.json"
} else {
    "codex-write-pulse-development.json"
};

#[derive(Deserialize, Serialize)]
struct Preference {
    enabled: bool,
}

#[derive(Deserialize, Serialize)]
struct Pulse {
    at: u64,
    #[serde(default)]
    round: Option<String>,
}

fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 1024 {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn preference(root: &Path) -> bool {
    let path = root.join(PREF);
    match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
        _ => read::<Preference>(&path).is_some_and(|value| value.enabled),
    }
}

pub(crate) fn setting(enabled: Option<bool>) -> Result<bool> {
    if crate::distribution::REFERENCE {
        return Err(Error::new(
            "AGENT_FOCUS_UNAVAILABLE",
            "预览版不切换应用前台。",
        ));
    }
    let root = Paths::user()?.root;
    checked_directory(&root)?;
    if let Some(enabled) = enabled {
        fs::create_dir_all(&root).map_err(io)?;
        let data = serde_json::to_vec(&Preference { enabled })?;
        write_file(&root.join(PREF), |file| {
            std::io::Write::write_all(file, &data)
        })?;
    }
    Ok(preference(&root))
}

pub(crate) fn pulse() {
    if !super::work::active() {
        send_pulse(None);
    }
}

pub(super) fn new_round(id: &str) {
    send_pulse(Some(id.into()));
}

fn send_pulse(round: Option<String>) {
    if crate::distribution::REFERENCE {
        return;
    }
    if !std::env::var_os("CODEX_THREAD_ID").is_some_and(|value| !value.is_empty()) {
        return;
    }
    let Ok(paths) = Paths::user() else {
        return;
    };
    if checked_directory(&paths.root).is_err() {
        return;
    }
    if fs::create_dir_all(&paths.root).is_err() {
        return;
    }
    let _ = write_file(&paths.root.join(PULSE), |file| {
        serde_json::to_writer(
            file,
            &Pulse {
                at: unix_ms(),
                round,
            },
        )
        .map_err(std::io::Error::other)
    });
}

#[derive(Default)]
pub(crate) struct FocusHistory(AtomicU64);
impl FocusHistory {
    pub(crate) fn left_window(&self) {
        self.0.store(unix_ms(), Ordering::Relaxed);
    }

    fn still_eligible(&self, write_at: u64) -> bool {
        // If the user switched away after the actual write, honor that choice;
        // don't bounce back just because the native polling tick came later.
        write_at > self.0.load(Ordering::Relaxed)
    }
}

#[cfg(target_os = "macos")]
fn app_is_active() -> bool {
    use objc2::runtime::{AnyObject, Bool};
    // SAFETY: this is called on the app's main thread, after AppKit setup.
    unsafe {
        let app: *mut AnyObject = objc2::msg_send![objc2::class!(NSApplication), sharedApplication];
        if app.is_null() {
            return true;
        }
        let active: Bool = objc2::msg_send![app, isActive];
        active.as_bool()
    }
}

#[cfg(not(target_os = "macos"))]
fn app_is_active() -> bool {
    false
}

struct Gate {
    since: u64,
    last: Option<u64>,
}
impl Gate {
    fn take(&mut self, pulse: Pulse, now: u64, enabled: bool) -> bool {
        let at = pulse.at;
        if at <= self.since || at > now || self.last.is_some_and(|last| at <= last) {
            return false;
        }
        let old = self.last.replace(at);
        enabled
            && now - at <= FRESH_MS
            && (pulse.round.is_some() || old.is_none_or(|last| at - last >= BURST_MS))
    }
}

pub(crate) fn observe<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    if crate::distribution::REFERENCE {
        return;
    }
    let Ok(paths) = Paths::user() else {
        return;
    };
    if checked_directory(&paths.root).is_err() {
        return;
    }
    let mut gate = Gate {
        since: unix_ms(),
        last: None,
    };
    std::thread::spawn(move || {
        let inbox = super::desktop_delivery::Inbox::start();
        let signal = paths.root.join(PULSE);
        let mut last_modified = None;
        super::work::observe(app.clone(), paths.root.clone(), gate.since);
        loop {
            // Process both app deliveries and focus pulses independently of WebView timers.
            std::thread::sleep(Duration::from_millis(280));

            if let Some(inbox) = &inbox {
                inbox.poll(&app);
            }
            let modified = fs::symlink_metadata(&signal)
                .ok()
                .and_then(|meta| meta.modified().ok());
            if modified.is_none() || last_modified == modified {
                continue;
            }
            last_modified = modified;
            let Some(pulse) = read::<Pulse>(&signal) else {
                continue;
            };
            let enabled = checked_directory(&paths.root).is_ok() && preference(&paths.root);
            let occurred = pulse.at;
            let expires = occurred.saturating_add(FRESH_MS);
            let round = pulse.round.clone();
            if !gate.take(pulse, unix_ms(), enabled) {
                continue;
            }
            let Some(window) = app.get_webview_window("main") else {
                continue;
            };
            let root = paths.root.clone();
            let handle = app.clone();
            // Consume the burst even if we are already frontmost, the window
            // closed, or the user turns the switch off before this callback.
            let verify = window.clone();
            let _ = app.run_on_main_thread(move || {
                if unix_ms() <= expires
                    && handle.state::<FocusHistory>().still_eligible(occurred)
                    && preference(&root)
                    && (!app_is_active() || window.is_focused().ok() == Some(false))
                {
                    #[cfg(target_os = "macos")]
                    {
                        if let Err(error) = handle.show() {
                            eprintln!("HateCut show: {error}");
                        }
                        // SAFETY: the callback runs on AppKit's main thread. Only activate
                        // this process, never look up an installed copy by bundle name.
                        unsafe {
                            use objc2::runtime::{AnyObject, Bool};
                            let current: *mut AnyObject =
                                objc2::msg_send![objc2::class!(NSApplication), sharedApplication];
                            if !current.is_null() {
                                let _: () =
                                    objc2::msg_send![current,activateIgnoringOtherApps:Bool::YES];
                            }
                        }
                    }
                    for outcome in [window.unminimize(), window.show(), window.set_focus()] {
                        if let Err(error) = outcome {
                            eprintln!("HateCut focus: {error}");
                        }
                    }
                }
            });
            let root = paths.root.clone();
            let handle = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(500));
                let _ = handle.run_on_main_thread(move || {
                    let mut info = visibility(&verify);
                    info["at"] = serde_json::json!(occurred);
                    info["round"] = serde_json::json!(round);
                    let _ = write_file(&focus_path(&root), |out| {
                        serde_json::to_writer(out, &info).map_err(std::io::Error::other)
                    });
                });
            });
        }
    });
}

fn focus_path(root: &Path) -> std::path::PathBuf {
    root.join(format!("{PULSE}.focus"))
}

pub(super) fn observation(root: &Path) -> serde_json::Value {
    let mut info = read::<serde_json::Value>(&focus_path(root)).unwrap_or_default();
    if !info.is_null() && info["at"].as_u64() != read::<Pulse>(&root.join(PULSE)).map(|p| p.at) {
        info = serde_json::Value::Null
    }
    info
}

pub(crate) fn visibility<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) -> serde_json::Value {
    let data = serde_json::json!({"focused":window.is_focused().ok(),"visible":window.is_visible().ok(),"minimized":window.is_minimized().ok()});
    #[cfg(target_os = "macos")]
    let mut data = data;
    #[cfg(target_os = "macos")]
    if let Ok(ptr) = window.ns_window()
        && !ptr.is_null()
    {
        // SAFETY: the native window is borrowed only in this main-thread callback.
        unsafe {
            use objc2::runtime::{AnyObject, Bool};
            let native = ptr.cast::<AnyObject>();
            let state: usize = objc2::msg_send![native, occlusionState];
            let space: Bool = objc2::msg_send![native, isOnActiveSpace];
            let workspace: *mut AnyObject =
                objc2::msg_send![objc2::class!(NSWorkspace), sharedWorkspace];
            let front: *mut AnyObject = objc2::msg_send![workspace, frontmostApplication];
            if !front.is_null() {
                let pid: i32 = objc2::msg_send![front, processIdentifier];
                data["frontmost"] = serde_json::json!(pid as u32 == std::process::id());
            }
            data["onActiveSpace"] = serde_json::json!(space.as_bool());
            data["unoccluded"] = serde_json::json!(state & 2 != 0);
        }
    }
    data
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_preference_defaults_on_and_explicit_off_is_read_back_conservatively() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(PREF);
        assert!(preference(root.path()));
        fs::write(&path, br#"{"enabled":false}"#).unwrap();
        assert!(!preference(root.path()));
        fs::write(&path, br#"{"enabled":true}"#).unwrap();
        assert!(preference(root.path()));
        fs::write(&path, "damaged fixture").unwrap();
        assert!(!preference(root.path()));
    }

    #[test]
    fn a_user_leaving_after_the_write_cancels_the_pending_focus() {
        let history = FocusHistory(AtomicU64::new(200));
        assert!(!history.still_eligible(199));
        assert!(!history.still_eligible(200));
        assert!(history.still_eligible(201));
    }

    #[test]
    fn explicit_round_can_start_immediately_after_previous_round() {
        let mut gate = Gate {
            since: 10,
            last: Some(100),
        };
        assert!(gate.take(
            Pulse {
                at: 120,
                round: Some("next".into())
            },
            125,
            true
        ));
        assert!(!gate.take(
            Pulse {
                at: 130,
                round: None
            },
            135,
            true
        ));
        assert!(!gate.take(
            Pulse {
                at: 140,
                round: Some("disabled".into())
            },
            145,
            false
        ));
    }

    #[test]
    fn native_burst_consumes_a_pulse_even_while_already_frontmost_or_disabled() {
        let mut gate = Gate {
            since: 100,
            last: None,
        };
        assert!(!gate.take(
            Pulse {
                at: 90,
                round: None
            },
            150,
            true
        ));
        assert!(gate.take(
            Pulse {
                at: 120,
                round: None
            },
            121,
            true
        ));
        assert!(!gate.take(
            Pulse {
                at: 300,
                round: None
            },
            310,
            true
        ));
        assert!(!gate.take(
            Pulse {
                at: 400,
                round: None
            },
            405,
            false
        ));
        assert!(!gate.take(
            Pulse {
                at: 500,
                round: None
            },
            501,
            true
        ));
        assert!(gate.take(
            Pulse {
                at: 6_501,
                round: None
            },
            6_600,
            true
        ));
        assert!(!gate.take(
            Pulse {
                at: 7_001,
                round: None
            },
            11_000,
            true
        ));
        assert!(!gate.take(
            Pulse {
                at: 7_001,
                round: None
            },
            11_000,
            true
        ));
    }
}
