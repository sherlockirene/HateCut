//! Optional networking tool, separate from speech models and user-installed tunnels.
use super::*;
use crate::storage::check;
use std::sync::atomic::{AtomicBool, Ordering};

static CURRENT: std::sync::Mutex<Option<Value>> = std::sync::Mutex::new(None);
pub(crate) struct Activity {
    quick: bool,
}
impl Activity {
    pub(crate) fn phase(&self, phase: &str) {
        self.report(phase, 0, 0);
    }
    fn report(&self, phase: &str, received: u64, speed: u64) {
        *CURRENT.lock().unwrap() = Some(
            json!({"phase":phase,"received":received,"total":PACKAGE.1,"speed":speed,"quick":self.quick}),
        );
    }
}
impl Drop for Activity {
    fn drop(&mut self) {
        *CURRENT.lock().unwrap() = None;
    }
}
#[tauri::command]
pub fn cloudflare_progress() -> Option<Value> {
    CURRENT.lock().unwrap().clone()
}

const VERSION: &str = "2026.12.2";
const PACKAGE: (&str, u64, &str, &str) = if cfg!(windows) {
    (
        "cloudflared-windows-amd64.exe",
        56006800,
        "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264",
        "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264",
    )
} else if cfg!(target_arch = "aarch64") {
    (
        "cloudflared-darwin-arm64.tgz",
        20120113,
        "9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3",
        "fc141a98e7ea45a691b9c5b72fde614b1e5f17bf4ae3e499084a8da6d6595082",
    )
} else {
    (
        "cloudflared-darwin-amd64.tgz",
        22082726,
        "f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97",
        "9baf2bba0c2d8e7cf4e78e7a452cd69a045d4c02d4b46e2267d2bb8e5230bbe7",
    )
};

fn path() -> Result<PathBuf> {
    if !cfg!(any(
        all(windows, target_arch = "x86_64"),
        target_os = "macos"
    )) {
        return Err(Error::new("TUNNEL_PLATFORM", "此平台暂不支持自动隧道。"));
    }
    let file = crate::distribution::AppDirs::current()?
        .data
        .join("network")
        .join(format!("cloudflared{}", std::env::consts::EXE_SUFFIX));
    check(&file)?;
    Ok(file)
}

fn verify(file: &Path) -> Result<bool> {
    check(file)?;
    Ok(file.is_file() && digest(file)? == PACKAGE.3)
}

fn install(file: &Path, cancel: &AtomicBool, activity: &Activity) -> Result<()> {
    let dir = file.parent().ok_or_else(invalid)?;
    let tmp = tempfile::tempdir_in(dir).map_err(io)?;
    let archive = tmp.path().join(if cfg!(windows) {
        "package.exe"
    } else {
        "package"
    });
    let (name, bytes, hash, _) = PACKAGE;
    let mut curl = github::system_curl()?;
    let started = std::time::Instant::now();
    activity.phase("download");
    let mut child = curl
        .current_dir(tmp.path())
        .args([
            "-q",
            "-fsL",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-redirs",
            "5",
            "--connect-timeout",
            "10",
            "--max-time",
            "150",
            "--retry",
            "1",
            "--max-filesize",
            &bytes.to_string(),
            "-o",
            if cfg!(windows) {
                "package.exe"
            } else {
                "package"
            },
        ])
        .arg(format!(
            "https://github.com/cloudflare/cloudflared/releases/download/{VERSION}/{name}"
        ))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(io)?;
    loop {
        if cancel.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Error::new("TUNNEL_CANCELLED", "已取消下载。"));
        }
        if let Some(status) = child.try_wait().map_err(io)? {
            if !status.success() {
                return Err(Error::new(
                    "TUNNEL_DOWNLOAD",
                    "无法下载 Cloudflare 组件，请检查 GitHub 网络连接并重试。",
                ));
            }
            break;
        }
        let received = size(&archive);
        activity.report(
            "download",
            received,
            (received as f64 / started.elapsed().as_secs_f64().max(0.1)) as u64,
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    activity.phase("verify");
    if size(&archive) != bytes || digest(&archive)? != hash {
        return Err(Error::new("TUNNEL_DIGEST", "网络组件校验失败，未安装。"));
    }
    #[cfg(target_os = "macos")]
    let binary = {
        let ok = Command::new("/usr/bin/tar")
            .env_remove("TAR_OPTIONS")
            .current_dir(tmp.path())
            .args(["-xzf", "package", "cloudflared"])
            .status()
            .map_err(io)?;
        if !ok.success() {
            return Err(invalid());
        }
        tmp.path().join("cloudflared")
    };
    #[cfg(not(target_os = "macos"))]
    let binary = archive;
    if !verify(&binary)? {
        return Err(invalid());
    }
    let version = crate::background_command(&binary)
        .arg("--version")
        .output()
        .map_err(io)?;
    if !version.status.success()
        || String::from_utf8_lossy(&version.stdout)
            .split_whitespace()
            .nth(2)
            != Some(VERSION)
    {
        return Err(invalid());
    }
    check(file)?;
    let mut staged = tempfile::NamedTempFile::new_in(dir).map_err(io)?;
    std::io::copy(&mut File::open(&binary).map_err(io)?, staged.as_file_mut()).map_err(io)?;
    staged
        .as_file()
        .set_permissions(fs::metadata(&binary).map_err(io)?.permissions())
        .map_err(io)?;
    staged.as_file().sync_all().map_err(io)?;
    if !verify(staged.path())? || cancel.load(Ordering::Acquire) {
        return Err(invalid());
    }
    staged.persist(file).map_err(|e| io(e.error))?;
    Ok(())
}

pub(crate) fn prepare(cancel: &AtomicBool, quick: bool) -> Result<(PathBuf, Activity, File)> {
    let file = path()?;
    let lock = exclusive(&file)?;
    let activity = Activity { quick };
    activity.phase("check");
    if !verify(&file)? {
        install(&file, cancel, &activity)?;
    }
    Ok((file, activity, lock))
}

fn exclusive(file: &Path) -> Result<File> {
    let dir = file.parent().ok_or_else(invalid)?;
    check(dir)?;
    fs::create_dir_all(dir).map_err(io)?;
    let name = dir.join("cloudflare.lock");
    check(&name)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(name)
        .map_err(io)?;
    lock.try_lock()
        .map_err(|_| Error::new("TUNNEL_BUSY", "请先停止外网访问或等待组件安装完成。"))?;
    Ok(lock)
}

pub fn action(op: &str) -> Result<Value> {
    let file = path()?;
    match op {
        "status" => {}
        "install" => {
            prepare(&AtomicBool::new(false), false)?;
        }
        "remove" => {
            let _lock = exclusive(&file)?;
            if file.try_exists().map_err(io)? {
                fs::remove_file(&file).map_err(io)?;
            }
        }
        _ => {
            return Err(Error::new(
                "INVALID_ARGUMENT",
                "请选择 status、install 或 remove。",
            ));
        }
    }
    Ok(
        json!({"version":VERSION,"bytes":PACKAGE.1,"installed":verify(&file)?,"present":file.is_file()}),
    )
}

#[tauri::command]
pub async fn cloudflare_component(op: String) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || action(&op))
        .await
        .map_err(io)?
}

#[test]
fn damaged_program_and_alias_are_not_accepted() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().canonicalize().unwrap().join("cloudflared");
    fs::write(&file, b"wrong").unwrap();
    assert!(!verify(&file).unwrap());
    let lock = exclusive(&file).unwrap();
    assert!(exclusive(&file).is_err());
    drop(lock);
    assert!(exclusive(&file).is_ok());
    #[cfg(unix)]
    {
        let alias = file.with_file_name("alias");
        std::os::unix::fs::symlink(file, &alias).unwrap();
        assert!(verify(&alias).is_err());
    }
}

#[test]
fn progress_reports_real_bytes_and_clears_on_drop() {
    let activity = Activity { quick: true };
    activity.report("download", 123, 45);
    let snapshot = cloudflare_progress().unwrap();
    assert_eq!(snapshot["received"], 123);
    assert_eq!(snapshot["total"], PACKAGE.1);
    assert_eq!(snapshot["speed"], 45);
    activity.phase("probe");
    assert_eq!(cloudflare_progress().unwrap()["phase"], "probe");
    drop(activity);
    assert!(cloudflare_progress().is_none());
}
