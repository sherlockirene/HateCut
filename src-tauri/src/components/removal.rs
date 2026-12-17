//! Shared deletion policy for status and the final component mutation.
use super::*;

const BUSY: &str = "请先停止语音处理、试听或导出，再移除组件。";

fn lock_usage(dir: &Path) -> Result<File> {
    let file = File::open(dir).map_err(io)?;
    file.try_lock()
        .map_err(|_| Error::new("COMPONENT_BUSY", BUSY))?;
    Ok(file)
}

fn dependency(dir: &Path, id: &str) -> Option<&'static str> {
    match id {
        coreml::SLOT if profiles::coreml_selected(dir) => {
            Some("请先切换到 ONNX CPU，再移除加速转写模型。")
        }
        "speech" if current(dir, "punctuate").is_some() => Some("请先移除智能标点。"),
        "runtime"
            if models::ROWS[1..5]
                .iter()
                .any(|part| models::installed(dir, part).is_some()) =>
        {
            Some("请先移除使用运行库的模型。")
        }
        _ => None,
    }
}

pub(super) fn describe(dir: &Path, rows: &mut [Value]) -> Option<&'static str> {
    for row in rows {
        let id = row["id"].as_str().unwrap_or_default();
        row["removeBlocked"] = json!(dependency(dir, id));
    }
    if !dir.exists() {
        return None;
    }
    lock_usage(dir).err().map(|error| {
        if error.code == "COMPONENT_BUSY" {
            BUSY
        } else {
            "暂时无法确认组件存储状态，不能移除组件。"
        }
    })
}

pub(super) fn apply(dir: &Path, id: &str) -> Result<()> {
    // Keep all live decoders/workers on the same shared lease. Recheck the
    // dependencies under the component operation lock, not from a GUI hint.
    let _usage = lock_usage(dir)?;
    if let Some(reason) = dependency(dir, id) {
        return Err(Error::new("COMPONENT_DEPENDENCY", reason));
    }
    models::remove(dir, id)?;
    if id == "speech" {
        for part in models::GROUP {
            models::remove(dir, part)?;
        }
    }
    models::retire_legacy_files(dir, id)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn installed(dir: &Path, id: &str) -> PathBuf {
        let leaf = format!("{}-fixture", slot_key(id));
        let folder = dir.join(&leaf);
        fs::create_dir(&folder).unwrap();
        for name in names(id).unwrap() {
            fs::write(folder.join(name), b"fixture").unwrap();
        }
        fs::write(pointer(dir, id), leaf).unwrap();
        folder
    }

    #[test]
    fn active_usage_blocks_removal_and_preserves_the_exact_slot() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let targets = [installed(dir, "sensevoice"), installed(dir, "media")];
        let lease = File::open(dir).unwrap();
        lease.try_lock_shared().unwrap();
        let mut rows = [json!({"id":"sensevoice"}), json!({"id":"media"})];
        assert_eq!(describe(dir, &mut rows), Some(BUSY));
        assert_eq!(apply(dir, "sensevoice").unwrap_err().code, "COMPONENT_BUSY");
        assert!(targets.iter().all(|path| path.is_dir()));

        drop(lease);
        assert_eq!(describe(dir, &mut rows), None);
        apply(dir, "sensevoice").unwrap();
        assert!(!targets[0].exists() && targets[1].is_dir());
        assert!(pointer(dir, "media").is_file());
    }

    #[test]
    fn registry_reasons_match_runtime_dependencies_and_selected_coreml() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        installed(dir, "runtime");
        installed(dir, "align");
        installed(dir, coreml::SLOT);
        fs::write(dir.join(profiles::CHOICE), coreml::CHOICE).unwrap();

        let mut rows = [json!({"id":"runtime"}), json!({"id":coreml::SLOT})];
        assert_eq!(describe(dir, &mut rows), None);
        for (row, id) in rows.iter().zip(["runtime", coreml::SLOT]) {
            let blocked = apply(dir, id).unwrap_err();
            assert_eq!(blocked.code, "COMPONENT_DEPENDENCY");
            assert_eq!(row["removeBlocked"], blocked.message);
            assert!(current(dir, id).unwrap().is_dir());
        }
    }
}
