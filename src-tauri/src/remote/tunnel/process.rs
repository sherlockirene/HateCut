//! macOS uses a private control pipe. Windows closes the job with the host.
use super::*;
use std::{
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
};

pub(super) struct Process {
    child: Child,
    #[cfg(windows)]
    _job: std::os::windows::io::OwnedHandle,
    _home: tempfile::TempDir,
    pub(super) output: mpsc::Receiver<String>,
}

#[cfg(windows)]
fn attach(child: &Child) -> Result<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows::{
        Win32::{Foundation::HANDLE, System::JobObjects::*},
        core::PCWSTR,
    };
    // The job handle belongs to this process only. Closing it on exit, even
    // during an abnormal shutdown, terminates every assigned connector.
    unsafe {
        let job = CreateJobObjectW(None, PCWSTR::null()).map_err(failure)?;
        let owner = OwnedHandle::from_raw_handle(job.0);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&limits).cast(),
            std::mem::size_of_val(&limits) as u32,
        )
        .map_err(failure)?;
        AssignProcessToJobObject(job, HANDLE(child.as_raw_handle())).map_err(failure)?;
        Ok(owner)
    }
}

#[cfg(unix)]
fn connector(exe: &Path) -> Command {
    use std::os::unix::process::CommandExt;
    let mut cmd = Command::new("/bin/sh");
    // Positional arguments only. EOF also fires if the parent is forcibly killed.
    cmd.process_group(0)
        .args([
            "-c",
            r#"
        "$@" </dev/null &
        pid=$!
        exec 2>/dev/null
        read -r unused
        kill -KILL "$pid"
        wait "$pid"
    "#,
            "hatecut-tunnel",
        ])
        .arg(exe);
    cmd
}
#[cfg(windows)]
fn connector(exe: &Path) -> Command {
    crate::background_command(exe)
}

impl Process {
    pub(super) fn start(exe: &Path, port: u16) -> Result<Self> {
        let home = tempfile::tempdir().map_err(failure)?;
        let mut cmd = connector(exe);
        for (key, _) in std::env::vars_os() {
            let name = key.to_string_lossy().to_ascii_uppercase();
            if name.starts_with("TUNNEL_")
                || name.starts_with("CLOUDFLARE_")
                || name.starts_with("CF_")
            {
                cmd.env_remove(key);
            }
        }
        let config = home.path().join("empty.yml");
        std::fs::write(&config, b"{}\n").map_err(failure)?;
        cmd.current_dir(home.path())
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .args(["tunnel", "--config"])
            .arg(&config)
            .args([
                "--no-autoupdate",
                "--metrics",
                "127.0.0.1:0",
                "--grace-period",
                "1s",
                "--url",
            ])
            .arg(format!("http://127.0.0.1:{port}"));
        Self::spawn(cmd, home)
    }

    fn spawn(mut cmd: Command, home: tempfile::TempDir) -> Result<Self> {
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(failure)?;
        #[cfg(windows)]
        let job = attach(&child).inspect_err(|_| {
            let _ = child.kill();
            let _ = child.wait();
        })?;
        let stderr = child.stderr.take().unwrap();
        let (tx, output) = mpsc::sync_channel(16);
        let process = Self {
            child,
            output,
            _home: home,
            #[cfg(windows)]
            _job: job,
        };
        std::thread::Builder::new()
            .name("quick-tunnel".into())
            .spawn(move || {
                let mut reader = BufReader::new(stderr);
                loop {
                    let mut line = String::new();
                    match reader.by_ref().take(8192).read_line(&mut line) {
                        Ok(0) | Err(_) => break,
                        _ => {
                            if line.contains("trycloudflare.com")
                                || line.contains("Registered tunnel connection")
                            {
                                let _ = tx.try_send(line);
                            }
                        }
                    }
                }
            })
            .map_err(failure)?;
        Ok(process)
    }

    pub(super) fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
            && !matches!(
                self.output.try_recv(),
                Err(mpsc::TryRecvError::Disconnected)
            )
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        #[cfg(unix)]
        for _ in 0..20 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        #[cfg(unix)]
        // This connector is the leader of a dedicated child process group.
        unsafe {
            libc::kill(-(self.child.id() as i32), libc::SIGKILL);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
#[cfg(unix)]
fn closing_the_control_pipe_reaps_connector() {
    let mut cmd = connector(Path::new("/bin/sleep"));
    cmd.arg("60");
    let mut process = Process::spawn(cmd, tempfile::tempdir().unwrap()).unwrap();
    drop(process.child.stdin.take());
    for _ in 0..100 {
        if process.child.try_wait().unwrap().is_some() {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("connector survived parent pipe");
}

#[test]
#[cfg(unix)]
fn exited_connector_is_detected_even_when_supervisor_is_waiting() {
    let cmd = connector(Path::new("/usr/bin/false"));
    let mut process = Process::spawn(cmd, tempfile::tempdir().unwrap()).unwrap();
    for _ in 0..100 {
        if !process.alive() {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("connector exit was missed");
}
