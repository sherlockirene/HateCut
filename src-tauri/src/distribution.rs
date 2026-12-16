//! Reference-preview state is deliberately separate from the regular installation.
use crate::live::{Error, Result};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) const REFERENCE: bool = cfg!(hatecut_reference_preview);
pub(crate) const PUBLIC: bool = cfg!(hatecut_public_release);
pub(crate) const BUNDLE: &str = if REFERENCE {
    "com.hatecut.reference"
} else if PUBLIC {
    "com.hatecut.desktop"
} else {
    "com.podcasteditor.desktop"
};
pub(crate) const REFERENCE_TERMS: &str = "funasr-model-license-1.1-reference";

pub(crate) fn support_root(home: &Path) -> PathBuf {
    home.join("Library/Application Support").join(BUNDLE)
}

pub(crate) fn reference_consent_path(components: &Path) -> PathBuf {
    components.join("reference-terms")
}

fn reference_dismissal_path(components: &Path) -> PathBuf {
    components.join("reference-terms-dismissed")
}

fn has_terms_marker(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() == REFERENCE_TERMS.len() as u64)
        && fs::read_to_string(path).is_ok_and(|contents| contents == REFERENCE_TERMS)
}

pub(crate) fn model_terms_accepted(components: &Path) -> bool {
    !REFERENCE || has_terms_marker(&reference_consent_path(components))
}

pub(crate) fn consent_status(dir: &Path, configured: bool) -> Value {
    json!({"terms":REFERENCE_TERMS,"accepted":model_terms_accepted(dir),"configured":configured,
        "dismissed":has_terms_marker(&reference_dismissal_path(dir))})
}

pub(crate) fn save_reference_choice(
    dir: &Path,
    id: &str,
    input: Option<&str>,
    configured: bool,
    accepted: bool,
) -> Result<()> {
    if !REFERENCE || id != REFERENCE_TERMS || input.is_some() || !configured {
        return Err(Error::new(
            "COMPONENT_REFERENCE",
            "请核对当前参考模型条款和下载源。",
        ));
    }
    fs::create_dir_all(dir).map_err(|e| Error::new("COMPONENT_IO", e.to_string()))?;
    let path = if accepted {
        reference_consent_path(dir)
    } else {
        reference_dismissal_path(dir)
    };
    crate::storage::check(&path)?;
    crate::components::atomic(&path, REFERENCE_TERMS.as_bytes())
}

pub(crate) fn check_reference_scope(group: &str, data: &[u8]) -> Result<()> {
    if REFERENCE
        && group != "media"
        && serde_json::from_slice::<Value>(data)
            .ok()
            .is_none_or(|source| source["purpose"] != "reference-only")
    {
        return Err(Error::new(
            "COMPONENT_SCOPE",
            "参考预览仅安装标明参考用途的签名模型。",
        ));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn open_reference_model_link(id: String) -> Result<()> {
    // Only the pinned links in this list are reachable; there is no URL parameter.
    #[cfg(target_os = "macos")]
    if REFERENCE {
        let links: Value =
            serde_json::from_str(include_str!("../../src/platform/referenceModelLinks.json"))
                .expect("bundled reference model links");
        if let Some(url) = links.get(&id).and_then(Value::as_str) {
            let url = url.to_owned();
            use std::process::{Command, Stdio};
            let opened = tauri::async_runtime::spawn_blocking(move || {
                Command::new("/usr/bin/open")
                    .arg(url)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .is_ok_and(|status| status.success())
            })
            .await
            .unwrap_or(false);
            if opened {
                return Ok(());
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = id;
    Err(Error::new(
        "COMPONENT_REFERENCE",
        "无法打开模型来源，请稍后重试。",
    ))
}
