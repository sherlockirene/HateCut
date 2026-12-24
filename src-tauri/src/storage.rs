mod optional;
mod projects;
mod scoped;
mod selection;
mod webkit;
#[cfg(windows)]
mod windows_file;
#[cfg(windows)]
pub(crate) use windows_file::open_regular;
#[cfg(not(windows))]
pub(crate) fn open_regular(path: &Path, options: &mut fs::OpenOptions) -> io::Result<fs::File> {
    options.open(path)
}

use crate::distribution::AppDirs;
use crate::live::{Error, Result};
pub(crate) use projects::register_project;
pub(crate) use selection::Stamp;
use serde_json::{Value, json};
use std::collections::HashSet;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::{
    fs, io,
    path::{Path, PathBuf},
    process::Command,
};
const ID: &str = crate::distribution::BUNDLE;
fn failed(err: io::Error) -> Error {
    Error::new("STORAGE_IO", err.to_string())
}
fn unsafe_path() -> Error {
    Error::new("STORAGE_PATH", "路径异常或含符号链接，已停止清理。")
}
pub(crate) fn redirected(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

pub(crate) fn check(path: &Path) -> Result<()> {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return Err(unsafe_path());
    }
    for p in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        match fs::symlink_metadata(p) {
            Ok(m) if redirected(&m) => return Err(unsafe_path()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => break,
            Err(e) => return Err(failed(e)),
            _ => {}
        }
    }
    Ok(())
}
fn size(path: &Path, seen: &mut HashSet<(u64, u64)>) -> Result<u64> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(failed(e)),
    };
    #[cfg(windows)]
    if redirected(&meta) {
        return Err(unsafe_path());
    }
    if meta.is_file() {
        #[cfg(unix)]
        if !seen.insert((meta.dev(), meta.ino())) {
            return Ok(0);
        }
        return Ok(meta.len());
    }
    let mut total = 0;
    if meta.is_dir() {
        for entry in fs::read_dir(path).map_err(failed)? {
            total += size(&entry.map_err(failed)?.path(), seen)?;
        }
    }
    Ok(total)
}
fn bundle() -> Result<PathBuf> {
    let bad = || {
        Error::new(
            "STORAGE_BUNDLE",
            "请从本机已安装的应用内卸载，或退出后手动移到废纸篓。",
        )
    };
    let exe = std::env::current_exe()
        .map_err(failed)?
        .canonicalize()
        .map_err(failed)?;
    let app = exe.ancestors().nth(3).ok_or_else(bad)?;
    if app.extension().is_some_and(|e| e == "app")
        && exe.parent() == Some(app.join("Contents/MacOS").as_path())
        && !app.starts_with("/Volumes")
        && !app.to_string_lossy().contains("/AppTranslocation/")
        && Command::new("/usr/bin/plutil")
            .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
            .arg(app.join("Contents/Info.plist"))
            .output()
            .is_ok_and(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == ID)
        && Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(app)
            .output()
            .is_ok_and(|o| o.status.success())
        && Command::new("/bin/test")
            .arg("-w")
            .arg(app.parent().ok_or_else(bad)?)
            .status()
            .is_ok_and(|s| s.success())
    {
        return Ok(app.into());
    }
    Err(bad())
}
fn busy() -> Error {
    Error::new(
        "STORAGE_BUSY",
        "请先退出其他实例，等待组件或 CLI 操作完成。",
    )
}
fn check_activity(dir: &Path) -> Result<()> {
    check(dir)?;
    if !dir.try_exists().map_err(failed)? {
        return Ok(());
    }
    for project in fs::read_dir(dir).map_err(failed)? {
        let project = project.map_err(failed)?;
        if !project.file_type().map_err(failed)?.is_dir() {
            continue;
        }
        for entry in fs::read_dir(project.path()).map_err(failed)? {
            let entry = entry.map_err(failed)?;
            if entry.file_type().map_err(failed)?.is_file()
                && entry.path().extension().is_some_and(|e| e == "lock")
                && crate::agent::activity::running(&entry.path())?
            {
                return Err(busy());
            }
        }
    }
    Ok(())
}

fn home() -> Result<PathBuf> {
    std::env::home_dir()
        .filter(|p| p.is_absolute() && p.parent().is_some())
        .ok_or_else(unsafe_path)?
        .canonicalize()
        .map_err(failed)
}
const SCOPED: Option<&str> = if crate::distribution::REFERENCE || crate::distribution::PUBLIC {
    Some(ID)
} else {
    None
};

fn local_inventory(dirs: &AppDirs, op: &str, apply: bool) -> Result<Value> {
    if op != "inspect" || apply {
        return Err(Error::new(
            "STORAGE_SCOPE",
            "Windows 支持存储盘点和未完成下载清理。",
        ));
    }
    let (rows, total) = local_rows(dirs)?;
    let cleanable: u64 = rows
        .iter()
        .filter(|r| r.group == "clear")
        .map(|r| r.bytes)
        .sum();
    Ok(
        json!({"scoped":true,"items":rows,"bytes":total,"projectBytes":0,"cleanableBytes":cleanable}),
    )
}

fn local_rows(dirs: &AppDirs) -> Result<(Vec<selection::Row>, u64)> {
    let mut rows = Vec::new();
    let mut total = 0_u64;
    for (id, name, path) in [
        ("components", "模型与组件", dirs.components()),
        ("sources", "内部素材", dirs.data.join("sources")),
        ("examples", "示例工程", dirs.data.join("Examples")),
        ("cache", "应用缓存", dirs.cache.clone()),
    ] {
        check(&path)?;
        let bytes = size(&path, &mut HashSet::new())?;
        total = total.saturating_add(bytes);
        rows.push(selection::Row::info(
            id,
            name,
            "仅展示，不清理。",
            vec![path],
            bytes,
        ));
    }
    let dir = crate::components::windows::download_dir(&dirs.components());
    if let Some(row) = optional::windows_row(&dir)? {
        rows[0].bytes = rows[0].bytes.saturating_sub(row.bytes);
        rows.push(row);
    }
    Ok((rows, total))
}

#[cfg(windows)]
pub fn windows_downloads(apply: bool, token: Option<&str>) -> Result<Value> {
    let dir = crate::components::windows::download_dir(&AppDirs::current()?.components());
    optional::windows_downloads(&dir, apply, token)
}

pub fn run(op: &str, apply: bool) -> Result<Value> {
    if cfg!(windows) {
        return local_inventory(&AppDirs::current()?, op, apply);
    }
    let home = home()?;
    if let Some(id) = SCOPED {
        scoped::run(&home, id, op, apply)
    } else {
        run_at(&home, op, apply)
    }
}

fn run_at(home: &Path, op: &str, apply: bool) -> Result<Value> {
    if !cfg!(target_os = "macos")
        || !matches!(
            op,
            "inspect" | "downloads" | "models" | "reset" | "uninstall"
        )
        || (op == "inspect" && apply)
    {
        return Err(Error::new(
            "STORAGE_ARGUMENT",
            "请指定 inspect、downloads、models、reset 或 uninstall。",
        ));
    }
    let app = if op == "uninstall" {
        Some(bundle()?)
    } else {
        None
    };
    let dirs = AppDirs::resolve(home, ID)?;
    let components = dirs.components();
    if op == "downloads" {
        return optional::downloads(&components, apply);
    }
    let data = dirs.data;
    let agent = home.join(".local/share/podcast-desktop/agent");
    let skill = home.join(".agents/skills/podcast-edit");
    let mut paths = vec![
        ("模型与组件", components.clone()),
        ("Python 语音环境", data.join("speech")),
    ];
    let full = op != "models";
    // The external integration is informational, never part of a deletion plan.
    if op == "inspect" {
        check(&agent)?;
        check(&skill.join("references"))?;
        for file in crate::agent::installed_skill_files(&agent, &skill)? {
            paths.push(("Codex 技能", file));
        }
        paths.push(("Codex 集成", agent.clone()));
    }
    if full {
        for (dir, label) in [
            ("WebKit", "界面持久数据"),
            ("Caches", "界面与其他缓存"),
            ("HTTPStorages", "网络存储"),
            ("Logs", "日志"),
        ] {
            paths.push((label, home.join("Library").join(dir).join(ID)));
        }
        for file in [
            "Preferences/com.podcasteditor.desktop.plist",
            "Saved Application State/com.podcasteditor.desktop.savedState",
            "Preferences/podcast-desktop.plist",
            "Caches/podcast-desktop/WebKit",
            "WebKit/podcast-desktop",
        ] {
            let label = match file {
                "Caches/podcast-desktop/WebKit" => "界面与其他缓存",
                "WebKit/podcast-desktop" => "界面持久数据",
                _ => "偏好与窗口状态",
            };
            paths.push((label, home.join("Library").join(file)));
        }
        paths.push(("语音设置", home.join(".config/podcast-desktop/speech.json")));
        paths.push(("内部工程与设置", data.clone()));
    }
    if let Some(path) = app.as_ref() {
        paths.push(("应用程序", path.clone()));
    }
    if apply {
        // A protected integration might itself have been redirected into an
        // application directory. Refuse rather than delete its target.
        check(&agent)?;
        check(&skill)?;
        check(&skill.join("references"))?;
        for (_, path) in &paths {
            check(path)?;
        }
    }
    let mut locks = vec![];
    if apply {
        if full
            && Command::new("/usr/bin/pgrep")
                .args(["-x", "podcast-desktop"])
                .output()
                .map_err(failed)?
                .status
                .code()
                != Some(1)
        {
            return Err(busy());
        }
        check_activity(&agent.join("activity"))?;
        if components.is_dir() {
            locks.push(optional::exclusive_use(&components)?);
        }
        for lock in [components.join("lock"), agent.join("install.lock")]
            .iter()
            .take(if full { 2 } else { 1 })
        {
            check(lock)?;
            if lock.try_exists().map_err(failed)? {
                let file = fs::File::open(lock).map_err(failed)?;
                file.try_lock().map_err(|_| busy())?;
                locks.push(file);
            }
        }
    }
    let mut items = vec![];
    let mut bytes = 0;
    let mut seen = HashSet::new();
    for (name, path) in &paths {
        check(path)?;
        // Visit children first; hard links and nested roots contribute once.
        let n = size(path, &mut seen)?;
        if path.try_exists().map_err(failed)? {
            items.push(json!({"name":name,"path":path,"bytes":n}));
            bytes += n;
        }
    }
    if apply {
        for (_, path) in &paths {
            check(path)?;
            if !path.try_exists().map_err(failed)? {
                continue;
            }
            if path.is_dir() {
                fs::remove_dir_all(path)
            } else {
                fs::remove_file(path)
            }
            .map_err(failed)?;
            if path.try_exists().map_err(failed)? {
                return Err(busy());
            }
        }
        if full {
            let _ = fs::remove_dir(home.join(".config/podcast-desktop"));
        }
    }
    Ok(json!({"items":items,"bytes":bytes,"applied":apply}))
}

// No user-controlled paths are interpolated into the shell program.
const AFTER_EXIT: &str = r#"
    while kill -0 "$1" 2>/dev/null; do /bin/sleep 0.2; done
    /bin/sleep 1
    "$2" storage "$3" --apply || /usr/bin/osascript -e 'display alert "清理未完成" message "请退出其他实例，检查文件权限和组件任务后重试。"'
"#;

#[tauri::command]
pub async fn storage_action(
    app: tauri::AppHandle,
    webview: tauri::WebviewWindow,
    op: String,
    apply: bool,
    selected: Option<Vec<String>>,
    projects: Option<Vec<String>>,
    token: Option<String>,
) -> Result<Value> {
    if webview.label() != "main" {
        return Err(unsafe_path());
    }
    scoped::check_action(SCOPED, &op)?;
    let window = webview.label().to_owned();
    let namespace = if matches!(op.as_str(), "inspect" | "clean") {
        webkit::namespace(&webview).await
    } else {
        None
    };
    let (mut result, disk) = tauri::async_runtime::spawn_blocking(move || {
        if cfg!(windows) && !matches!(op.as_str(), "inspect" | "clean") {
            return run(&op, apply).map(|view| (view, false));
        }
        let home = home()?;
        let mut pending = selection::PENDING.lock().map_err(|_| busy())?;
        let approval = pending.take();
        if matches!(op.as_str(), "inspect" | "clean") {
            return selection::select(
                &home,
                if cfg!(windows) { Some(ID) } else { SCOPED },
                namespace,
                window,
                &op,
                apply,
                projects.unwrap_or_default(),
                selected.unwrap_or_default(),
                token,
                approval,
                &mut pending,
            );
        }
        if !matches!(op.as_str(), "reset" | "uninstall") {
            return Err(unsafe_path());
        }
        let mut plan = run(&op, false)?;
        if !apply {
            if plan["items"].as_array().is_none_or(|v| v.is_empty()) {
                return Ok((plan, false));
            }
            let permit = selection::Permit::danger(&window, &op, &plan)?;
            plan["token"] = json!(permit.token);
            *pending = Some(permit);
            return Ok((plan, false));
        }
        selection::require_danger(approval, &window, &op, &plan, token)?;
        after_exit(app, op, plan).map(|v| (v, false))
    })
    .await
    .map_err(|_| busy())??;
    if disk && let Err(message) = webkit::clear_disk_cache(webview).await {
        selection::disk_error(&mut result, message);
    }
    Ok(result)
}

fn after_exit(app: tauri::AppHandle, op: String, preview: Value) -> Result<Value> {
    bundle()?;
    let cli = std::env::current_exe()
        .map_err(failed)?
        .with_file_name("podcastctl");
    if !cli.is_file() {
        return Err(unsafe_path());
    }
    Command::new("/bin/sh")
        .current_dir("/")
        .args(["-c", AFTER_EXIT, "cleanup"])
        .arg(std::process::id().to_string())
        .arg(cli)
        .arg(op)
        .spawn()
        .map_err(failed)?;
    app.exit(0);
    Ok(preview)
}

#[cfg(test)]
mod boundaries;
