//! Non-publishable, isolated hosted WKWebView check. No test entry in tag builds.
use std::{fs, path::PathBuf};

fn home() -> Option<PathBuf> {
    if std::env::var("GITHUB_ACTIONS").as_deref() != Ok("true")
        || std::env::var("GITHUB_REPOSITORY").as_deref() != Ok("sherlockirene/HateCut")
        || std::env::var("HATECUT_REFERENCE_GUI_TEST").as_deref() != Ok("1")
    {
        return None;
    }
    let root = PathBuf::from(std::env::var_os("RUNNER_TEMP")?)
        .canonicalize()
        .ok()?;
    let home = std::env::home_dir()?.canonicalize().ok()?;
    if home.parent() != Some(root.as_path())
        || !home
            .file_name()?
            .to_str()?
            .starts_with("hatecut-reference-gui-")
    {
        return None;
    }
    Some(home)
}

pub fn start(webview: &tauri::Webview<tauri::Wry>) {
    let mode = match std::env::var("HATECUT_REFERENCE_GUI_MODE").as_deref() {
        Ok("dismiss") => "dismiss",
        Ok("dismissed") => "dismissed",
        Ok("install") => "install",
        Ok("accepted") => "accepted",
        _ => return,
    };
    if home().is_some() {
        let _ = webview.eval(format!(
            "window.__hatecutReferenceGuiMode = '{mode}';{}",
            include_str!("../../scripts/reference-gui-driver.js")
        ));
    }
}

#[tauri::command]
pub fn reference_gui_receipt(phase: String) -> Result<(), String> {
    let home = home().ok_or("test HOME is not isolated")?;
    if phase.is_empty()
        || phase.len() > 50
        || !phase.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
    {
        return Err("invalid reference GUI checkpoint".into());
    }
    fs::write(home.join("reference-gui.txt"), phase).map_err(|error| error.to_string())
}
