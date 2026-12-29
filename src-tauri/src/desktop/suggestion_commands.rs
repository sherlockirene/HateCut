use crate::live::{Error, Result, Store};
use serde_json::Value;
use std::path::PathBuf;

#[tauri::command]
pub async fn edit_suggestions(
    sharing: tauri::State<'_, crate::remote::Sharing>,
    path: PathBuf,
    input: Value,
) -> Result<Value> {
    let sharing = sharing.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = Store::open(&path)?;
        if matches!(
            input["op"].as_str(),
            Some("list" | "preview" | "fine_status")
        ) {
            store.suggestions(input, None)
        } else if input["op"] == "fine" {
            sharing.desktop_edit(&path, |_| Ok(()))?;
            let save = store.prepare_fine(input)?;
            sharing.desktop_edit(&path, |_| save())
        } else if input["op"] == "analyze" {
            let save = store.prepare_analysis(input)?;
            sharing.desktop_edit(&path, |_| save())
        } else {
            sharing.desktop_edit(&path, |_| store.suggestions(input, None))
        }
    })
    .await
    .map_err(|e| Error::new("PROJECT_IO", e.to_string()))?
}
#[tauri::command]
pub async fn suggestion_audio(
    path: PathBuf,
    input: Value,
    edited: bool,
) -> Result<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        Store::open(&path)?
            .suggestion_audio(input, edited)
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|e| Error::new("PROJECT_IO", e.to_string()))?
}
