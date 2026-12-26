//! Only managed Windows workers participate. Device preferences never change model identity.
use super::*;

fn valid(id: &str) -> bool {
    matches!(id, "auto" | "onnx-cpu" | "directml")
}

fn preference(dir: &Path) -> String {
    let path = dir.join("device");
    if check(&path).is_ok()
        && size(&path) <= 16
        && let Ok(id) = fs::read_to_string(path)
        && valid(&id)
    {
        return id;
    }
    "auto".into()
}

pub(super) fn select(dir: &Path, id: &str, custom: bool) -> Result<()> {
    if custom {
        return Err(Error::new("PROFILE_OVERRIDE", "自定义语音配置优先。"));
    }
    if !valid(id) {
        return Err(Error::new(
            "PROFILE_ARGUMENT",
            "请选择自动、CPU 或 DirectML。",
        ));
    }
    fs::create_dir_all(dir).map_err(io)?;
    check(&dir.join("lock"))?;
    let _lock = operation_lock(dir)?;
    let _lease = lease(dir, true)?;
    let path = dir.join("device");
    check(&path)?;
    atomic(&path, id.as_bytes())
}

pub(super) fn describe(dir: &Path) -> Value {
    let last = |op: &str| {
        let path = dir.join(format!("last-{op}"));
        (check(&path).is_ok() && size(&path) <= 512)
            .then(|| fs::read_to_string(path).ok())
            .flatten()
    };
    json!({"device":preference(dir),"transcribe":last("transcribe"),"align":last("align")})
}

pub(crate) fn mode() -> String {
    directory().map_or_else(|_| "onnx-cpu".into(), |dir| preference(&dir))
}

pub(crate) fn record(op: &str, value: &str) {
    if cfg!(windows)
        && matches!(op, "transcribe" | "align")
        && let Ok(dir) = directory()
    {
        let path = dir.join(format!("last-{op}"));
        if check(&path).is_ok() {
            let _ = atomic(&path, value.as_bytes());
        }
    }
}

#[test]
fn choices_are_local_and_cannot_override_external_profiles() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    assert_eq!(preference(&dir), "auto");
    select(&dir, "directml", false).unwrap();
    assert!(select(&dir, "other", false).is_err());
    assert!(select(&dir, "auto", true).is_err());
    assert_eq!(describe(&dir)["device"], "directml");
    let guard = lease(&dir, false).unwrap();
    assert!(select(&dir, "onnx-cpu", false).is_err());
    drop(guard);
    select(&dir, "onnx-cpu", false).unwrap();
    assert_eq!(preference(&dir), "onnx-cpu");
}
