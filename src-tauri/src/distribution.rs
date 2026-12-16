//! Reference-preview state is deliberately separate from the regular installation.
use crate::live::{Error, Result};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) const REFERENCE: bool = cfg!(hatecut_reference_preview);
pub(crate) const BUNDLE: &str = if REFERENCE {
    "com.hatecut.reference"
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

pub(crate) fn model_terms_accepted(components: &Path) -> bool {
    if !REFERENCE {
        return true;
    }
    let path = reference_consent_path(components);
    fs::symlink_metadata(&path)
        .is_ok_and(|m| m.is_file() && m.len() == REFERENCE_TERMS.len() as u64)
        && fs::read_to_string(&path).is_ok_and(|contents| contents == REFERENCE_TERMS)
}

pub(crate) fn consent_status(dir: &Path, configured: bool) -> Value {
    json!({"terms":REFERENCE_TERMS,"accepted":model_terms_accepted(dir),"configured":configured})
}

pub(crate) fn accept_reference(
    dir: &Path,
    id: &str,
    input: Option<&str>,
    configured: bool,
) -> Result<()> {
    if !REFERENCE || id != REFERENCE_TERMS || input.is_some() || !configured {
        return Err(Error::new(
            "COMPONENT_REFERENCE",
            "请核对当前参考模型条款和下载源。",
        ));
    }
    fs::create_dir_all(dir).map_err(|e| Error::new("COMPONENT_IO", e.to_string()))?;
    let path = reference_consent_path(dir);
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
