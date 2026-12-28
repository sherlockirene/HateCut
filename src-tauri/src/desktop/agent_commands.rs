use crate::speech::performance::Action as PerformanceAction;
use crate::{
    agent,
    live::{Error, Result},
};
use std::path::PathBuf;
use tauri_plugin_clipboard_manager::ClipboardExt;

#[tauri::command]
pub async fn connect_codex(ticket: Option<String>) -> Result<agent::Status> {
    tauri::async_runtime::spawn_blocking(move || {
        agent::install_checked(&agent::bundled_cli()?, ticket.as_deref())
    })
    .await
    .map_err(|error| Error::new("AGENT_INSTALL_IO", error.to_string()))?
}

#[tauri::command]
pub async fn codex_integration_status() -> Result<agent::Status> {
    tauri::async_runtime::spawn_blocking(agent::status)
        .await
        .map_err(|error| Error::new("AGENT_INSTALL_IO", error.to_string()))?
}

#[tauri::command]
pub async fn prepare_codex_integration() -> Result<agent::SkillVersion> {
    tauri::async_runtime::spawn_blocking(|| {
        static PREPARED: std::sync::Mutex<bool> = std::sync::Mutex::new(false);
        let mut done = PREPARED.lock().unwrap_or_else(|e| e.into_inner());
        if *done {
            return agent::skill_status();
        }
        let result = agent::sync_upgrade()?;
        *done = true;
        Ok(result)
    })
    .await
    .map_err(|error| Error::new("AGENT_INSTALL_IO", error.to_string()))?
}

#[tauri::command]
pub async fn codex_skill_status() -> Result<agent::SkillVersion> {
    tauri::async_runtime::spawn_blocking(agent::skill_status)
        .await
        .map_err(|error| Error::new("AGENT_INSTALL_IO", error.to_string()))?
}

#[tauri::command]
pub async fn open_codex_skill() -> Result<()> {
    tauri::async_runtime::spawn_blocking(agent::open_skill)
        .await
        .map_err(|error| Error::new("AGENT_SKILL_OPEN", error.to_string()))?
}

#[tauri::command]
pub async fn restore_codex_skill(ticket: String) -> Result<agent::RestoredSkill> {
    tauri::async_runtime::spawn_blocking(move || agent::restore_skill(&ticket))
        .await
        .map_err(|error| Error::new("AGENT_INSTALL_IO", error.to_string()))?
}

#[tauri::command]
pub async fn copy_codex_handoff(app: tauri::AppHandle, path: PathBuf) -> Result<()> {
    let handoff = tauri::async_runtime::spawn_blocking(move || agent::handoff(&path))
        .await
        .map_err(|error| Error::new("AGENT_INSTALL_IO", error.to_string()))??;
    app.clipboard()
        .write_text(handoff.prompt)
        .map_err(|error| Error::new("AGENT_CLIPBOARD", format!("无法复制工程提示：{error}")))
}

#[tauri::command]
pub(crate) fn active_project(
    window: tauri::Window,
    windows: tauri::State<'_, agent::Windows>,
    path: Option<PathBuf>,
) -> Result<()> {
    windows.set(window.label(), path.as_deref())
}

#[tauri::command]
pub async fn codex_foreground(enabled: Option<bool>) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || agent::foreground::setting(enabled))
        .await
        .map_err(|error| Error::new("AGENT_FOCUS_IO", error.to_string()))?
}

#[tauri::command]
pub async fn project_cli_activity(path: PathBuf) -> Result<Vec<agent::activity::Activity>> {
    tauri::async_runtime::spawn_blocking(move || agent::activity::project_activity(&path))
        .await
        .map_err(|error| Error::new("AGENT_ACTIVITY_IO", error.to_string()))?
}

fn require_dev() -> Result<()> {
    require_enabled(tauri::is_dev())
}

fn require_enabled(enabled: bool) -> Result<()> {
    if enabled {
        Ok(())
    } else {
        Err(Error::new(
            "DEV_MODE_REQUIRED",
            "此功能仅在开发模式下可用。",
        ))
    }
}

#[tauri::command]
pub(crate) fn speech_performance(
    app: tauri::AppHandle,
    path: PathBuf,
    action: PerformanceAction,
) -> Result<crate::speech::performance::Report> {
    require_enabled(crate::speech::performance::available())?;
    let report = crate::speech::performance::snapshot(&path, action);
    if matches!(action, PerformanceAction::Copy) {
        app.clipboard()
            .write_text(report.text())
            .map_err(|_| Error::new("SPEECH_CLIPBOARD", "无法复制性能统计，请重试。"))?;
    }
    Ok(report)
}

async fn debug_task<T: Send + 'static>(
    task: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    require_dev()?;
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| Error::new("AGENT_DEBUG_IO", error.to_string()))?
}

#[tauri::command]
pub async fn agent_debug_files(path: PathBuf) -> Result<agent::debug::DebugFiles> {
    debug_task(move || agent::debug::project_files(&path)).await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DebugAction {
    Open,
    CopyPath,
}

#[tauri::command]
pub async fn agent_debug_action(
    app: tauri::AppHandle,
    path: PathBuf,
    session: Option<String>,
    action: DebugAction,
) -> Result<()> {
    let text = debug_task(move || {
        let file = agent::debug::project_file(&path, session.as_deref())?;
        match action {
            DebugAction::Open => {
                open_debug_file(&file)?;
                Ok(None)
            }
            DebugAction::CopyPath => file
                .into_os_string()
                .into_string()
                .map(Some)
                .map_err(|_| Error::new("AGENT_DEBUG_IO", "文件路径含有无法复制的字符。")),
        }
    })
    .await?;
    if let Some(text) = text {
        app.clipboard()
            .write_text(text)
            .map_err(|error| Error::new("AGENT_CLIPBOARD", format!("无法复制文件路径：{error}")))?;
    }
    Ok(())
}

fn open_debug_file(file: &std::path::Path) -> Result<()> {
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("open");
        command.arg("-t");
        command
    };
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("notepad.exe");
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = std::process::Command::new("xdg-open");

    command
        .arg(file)
        .spawn()
        .map_err(|error| Error::new("AGENT_DEBUG_IO", format!("无法打开记录：{error}")))?;
    Ok(())
}

#[cfg(test)]
#[test]
fn speech_performance_preview_keeps_agent_files_developer_only() {
    let dev = tauri::is_dev();
    assert_eq!(require_dev().is_ok(), dev);
    assert_eq!(
        require_enabled(crate::speech::performance::available()).is_ok(),
        dev || cfg!(feature = "speech-perf-preview")
    );
}

#[tauri::command]
pub async fn codex_updates(enabled: Option<bool>) -> Result<bool> {
    agent::commentary::setting(enabled)
}

#[tauri::command]
pub async fn codex_follow(enabled: Option<bool>) -> Result<bool> {
    agent::commentary::follow(enabled)
}
