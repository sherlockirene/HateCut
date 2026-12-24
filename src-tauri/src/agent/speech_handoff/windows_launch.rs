use std::path::Path;

pub(super) fn spawn(desktop: &Path, request: &Path) -> bool {
    std::process::Command::new(desktop)
        .arg(request)
        .current_dir(desktop.parent().unwrap())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        env, fs,
        process::Command,
        thread,
        time::{Duration, Instant},
    };

    const ROOT: &str = "HATECUT_TEST_PIPE_ROOT";

    // Re-enter this test binary as the desktop. Wait for the parent to see
    // EOF before exiting, with a hard stop even if the launcher leaks pipes.
    #[test]
    fn windows_pipe_desktop() {
        let Some(root) = env::var_os(ROOT) else {
            return;
        };
        let root = Path::new(&root);
        fs::write(root.join("ready"), b"").unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !root.join("release").exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(25));
        }
        fs::write(root.join("exited"), b"").unwrap();
    }

    #[test]
    fn windows_pipe_launcher() {
        if env::var_os(ROOT).is_some() {
            assert!(spawn(
                &env::current_exe().unwrap(),
                Path::new("windows_pipe_desktop")
            ));
            println!("sent");
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let output = Command::new(env::current_exe().unwrap())
            .args(["windows_pipe_launcher", "--nocapture"])
            .env(ROOT, root)
            .output()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !root.join("ready").exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(25));
        }
        let alive = root.join("ready").exists() && !root.join("exited").exists();
        fs::write(root.join("release"), b"").unwrap();
        assert!(output.status.success(), "{output:?}");
        assert!(String::from_utf8_lossy(&output.stdout).contains("sent"));
        assert!(
            alive,
            "launcher pipes must close while the desktop is still running"
        );
        while !root.join("exited").exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(25));
        }
        assert!(root.join("exited").exists());
    }
}
