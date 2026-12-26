use std::{os::windows::ffi::OsStrExt, path::Path};
use windows::{
    Win32::{
        Foundation::CloseHandle,
        System::Threading::{CREATE_NO_WINDOW, CreateProcessW, PROCESS_INFORMATION, STARTUPINFOW},
    },
    core::{HSTRING, PWSTR},
};

pub(super) fn spawn(desktop: &Path, request: &Path) -> bool {
    let Some(directory) = desktop.parent() else {
        return false;
    };
    // Both arguments are files, never directories or arbitrary CLI switches.
    // Quote separately, preserve non-Unicode paths, and never invoke a shell.
    let mut line = Vec::new();
    for path in [desktop, request] {
        let units = path.as_os_str().encode_wide();
        if path.file_name().is_none() || units.clone().any(|c| c == 0 || c == 34) {
            return false;
        }
        if !line.is_empty() {
            line.push(b' ' as u16);
        }
        line.push(b'"' as u16);
        line.extend(units);
        line.push(b'"' as u16);
    }
    line.push(0);
    let startup = STARTUPINFOW {
        cb: size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut child = PROCESS_INFORMATION::default();
    // SAFETY: the mutable command line is NUL-terminated and all buffers live
    // through the call. Never inherit CLI handles, including the caller's
    // original pipes even when the standard streams have been redirected.
    unsafe {
        if let Err(error) = CreateProcessW(
            &HSTRING::from(desktop),
            Some(PWSTR(line.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_NO_WINDOW,
            None,
            &HSTRING::from(directory),
            &startup,
            &mut child,
        ) {
            eprintln!("Windows desktop launch failed: {error}");
            return false;
        }
        // Release our two handles without waiting for the desktop to exit.
        let _ = CloseHandle(child.hThread);
        let _ = CloseHandle(child.hProcess);
    }
    true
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

#[test]
fn windows_pipe_claim_waits_for_exclusive_handle_and_consumes_once() {
    use std::{fs, os::windows::fs::OpenOptionsExt};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("speech-fixture.hatecut-speech-request");
    fs::write(&path, b"fixture").unwrap();
    let mut held = Some(
        fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap(),
    );
    let mut calls = 0;
    let data = super::claim_io(|| {
        calls += 1;
        let result = fs::read(&path);
        drop(held.take());
        result
    })
    .unwrap();
    assert_eq!(data, b"fixture");
    assert_eq!(calls, 2);
    super::claim_io(|| fs::remove_file(&path)).unwrap();
    assert!(super::claim_io(|| fs::remove_file(&path)).is_err());
}
