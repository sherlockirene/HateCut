//! Quick Tunnel is a transport only. It never receives the pairing URL as an argument.
use super::*;
use std::{sync::mpsc, time::Duration};
mod process;
use process::Process;

fn origin(line: &str) -> Option<String> {
    line.split_whitespace().find_map(|word| {
        let label = word
            .strip_prefix("https://")?
            .trim_end_matches('/')
            .strip_suffix(".trycloudflare.com")?;
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return None;
        }
        Some(format!("https://{label}.trycloudflare.com/"))
    })
}

fn probe(base: &str, expected: &str) -> bool {
    let Ok(mut cmd) = crate::github::system_curl() else {
        return false;
    };
    cmd.args([
        "-q",
        "-fs",
        "--proto",
        "=https",
        "--max-time",
        "5",
        "--max-filesize",
        "128",
    ])
    .arg(format!("{base}.well-known/hatecut"))
    .output()
    .is_ok_and(|out| out.status.success() && out.stdout == expected.as_bytes())
}

struct Session {
    process: Process,
    _lock: std::fs::File,
}

fn connect(port: u16, expected: &str, cancel: &AtomicBool) -> Result<(String, Session)> {
    let (exe, activity, lock) = crate::components::cloudflare::prepare(cancel, true)?;
    activity.phase("register");
    if cancel.load(Ordering::Acquire) {
        return Err(failure("已取消连接。"));
    }
    let mut process = Process::start(&exe, port)?;
    let mut misses = 0;
    let start = Instant::now();
    let mut address = None;
    let mut registered = false;
    let mut next = Instant::now();
    while start.elapsed() < Duration::from_secs(50) && !cancel.load(Ordering::Acquire) {
        match process.output.recv_timeout(Duration::from_millis(150)) {
            Ok(line) => {
                registered |= line.contains("Registered tunnel connection");
                if address.is_none() {
                    address = origin(&line);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(failure("Cloudflare 隧道已退出，请检查网络后重试。"));
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if registered
            && let Some(base) = &address
            && Instant::now() >= next
        {
            activity.phase(if misses == 0 { "probe" } else { "retry" });
            if probe(base, expected) {
                return Ok((
                    base.clone(),
                    Session {
                        process,
                        _lock: lock,
                    },
                ));
            }
            misses += 1;
            // Never replace a URL after delivering it. During initial setup only,
            // try one fresh registration within the same deadline.
            if misses == 3
                && start.elapsed() < Duration::from_secs(35)
                && !cancel.load(Ordering::Acquire)
            {
                activity.phase("retry");
                drop(process);
                address = None;
                registered = false;
                process = Process::start(&exe, port)?;
            }
            next = Instant::now() + Duration::from_secs(2);
        }
    }
    if registered && address.is_some() {
        return Err(failure(
            "隧道已注册，但此电脑无法验证公网链接。请检查 trycloudflare.com 的网络和 HTTPS 连接，或切换到自定义隧道。",
        ));
    }
    Err(failure("外网连接未建立，请检查网络或切换到自定义隧道。"))
}

pub(super) struct Tunnel {
    task: tokio::task::JoinHandle<()>,
    pub(super) reconnecting: Arc<AtomicBool>,
}
impl Tunnel {
    pub(super) async fn stop(mut self) {
        self.task.abort();
        let _ = (&mut self.task).await;
    }
}
impl Drop for Tunnel {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Default)]
struct Health {
    offline: Option<Instant>,
}
impl Health {
    fn update(&mut self, ok: bool, now: Instant) -> bool {
        if ok {
            self.offline = None;
            return true;
        }
        now.duration_since(*self.offline.get_or_insert(now)) < Duration::from_secs(120)
    }
}

impl Server {
    pub async fn quick(
        path: PathBuf,
        projects: Vec<PathBuf>,
        cancel: Arc<AtomicBool>,
    ) -> Result<Self> {
        let mut server = Self::bind(path, false, None, true).await?;
        server.authorize_projects(projects)?;
        let expected = server.access.probe.clone();
        let port = server.port;
        let cancelled = cancel.clone();
        let (base, mut session) =
            tokio::task::spawn_blocking(move || connect(port, &expected, &cancelled))
                .await
                .map_err(failure)??;
        if cancel.load(Ordering::Acquire) || !server.access.valid() {
            return Err(failure("已取消或配对超时，请重试。"));
        }
        server.link.url = format!("{base}#{}", server.access.pin);
        server.link.qr = qr_code(&server.link.url)?;
        let access = server.access.clone();
        let handle = server.handle.clone();
        let reconnecting = Arc::new(AtomicBool::new(false));
        let warning = reconnecting.clone();
        let task = tokio::spawn(async move {
            let mut health = Health::default();
            let mut next = Instant::now() + Duration::from_secs(30);
            while access.valid() && session.process.alive() {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if Instant::now() >= next {
                    let url = base.clone();
                    let nonce = access.probe.clone();
                    let ok = tokio::task::spawn_blocking(move || probe(&url, &nonce))
                        .await
                        .unwrap_or(false);
                    warning.store(!ok, Ordering::Release);
                    if !health.update(ok, Instant::now()) {
                        break;
                    }
                    next = Instant::now() + Duration::from_secs(if ok { 30 } else { 8 });
                }
            }
            access.revoke();
            handle.shutdown();
            drop(session);
        });
        server.tunnel = Some(Tunnel { task, reconnecting });
        Ok(server)
    }

    pub async fn wait_until_closed(&self) {
        while self.access.valid() {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_accept_cloudflare_subdomains() {
        assert_eq!(
            origin("INF | https://one-2.trycloudflare.com |").unwrap(),
            "https://one-2.trycloudflare.com/"
        );
        for word in [
            "http://x.trycloudflare.com",
            "https://x.trycloudflare.com.bad",
            "https://bad@x.trycloudflare.com",
            "https://api.trycloudflare.com/tunnel",
            "https://x.y.trycloudflare.com",
            "https://-x.trycloudflare.com",
            "https://x.trycloudflare.com/#pin",
        ] {
            assert!(origin(word).is_none());
        }
    }
    #[test]
    fn outage_resets_after_recovery_and_expires_after_two_minutes() {
        let mut health = Health::default();
        let now = Instant::now();
        for (ok, seconds, alive) in [
            (false, 0, true),
            (true, 90, true),
            (false, 100, true),
            (false, 219, true),
            (false, 220, false),
        ] {
            assert_eq!(health.update(ok, now + Duration::from_secs(seconds)), alive);
        }
    }
}

#[test]
fn revoked_session_and_repeated_pairing_fail() {
    tauri::async_runtime::block_on(async {
        let temp = tempfile::tempdir().unwrap();
        let s = Access::new(temp.path().to_owned()).unwrap();
        let mut headers = HeaderMap::new();
        for _ in 0..10 {
            assert!(pair(State(s.clone()), headers.clone()).await.is_err());
        }
        assert!(matches!(
            pair(State(s.clone()), headers.clone()).await,
            Err(error::Failure::Status(StatusCode::TOO_MANY_REQUESTS))
        ));
        headers.insert("x-hatecut", s.pin.parse().unwrap());
        let key = pair(State(s.clone()), headers.clone()).await.ok().unwrap();
        assert!(s.authenticate(&key).is_some());
        assert!(pair(State(s.clone()), headers.clone()).await.is_err());
        s.revoke();
        assert!(!s.valid());
        assert!(pair(State(s), headers).await.is_err());
    });
}

#[test]
fn cancelling_a_pending_start_invalidates_its_result() {
    let mut state = SharedState::default();
    let cancel = state.cancel.clone();
    state.stop();
    assert!(cancel.load(Ordering::Acquire));
}
