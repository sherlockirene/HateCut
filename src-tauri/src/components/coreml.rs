//! Signed Apple Silicon ASR, using a separate catalog from the ONNX route.
//! Flat release objects become hard links at a stable Core ML model URL.
use super::*;
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

pub(super) const SLOT: &str = "sensevoice-coreml";
pub(super) const CHOICE: &str = "apple-coreml";
pub(super) const FILES: [&str; 11] = [
    "frontend-analytics.bin",
    "frontend-metadata.bin",
    "frontend-metadata.json",
    "frontend-model.mil",
    "frontend-weight.bin",
    "encoder-analytics.bin",
    "encoder-metadata.bin",
    "encoder-metadata.json",
    "encoder-model.mil",
    "encoder-weight.bin",
    "vocab.json",
];
const PATHS: [&str; 11] = [
    "SenseVoicePreprocessor.mlmodelc/analytics/coremldata.bin",
    "SenseVoicePreprocessor.mlmodelc/coremldata.bin",
    "SenseVoicePreprocessor.mlmodelc/metadata.json",
    "SenseVoicePreprocessor.mlmodelc/model.mil",
    "SenseVoicePreprocessor.mlmodelc/weights/weight.bin",
    "SenseVoiceSmall_int8.mlmodelc/analytics/coremldata.bin",
    "SenseVoiceSmall_int8.mlmodelc/coremldata.bin",
    "SenseVoiceSmall_int8.mlmodelc/metadata.json",
    "SenseVoiceSmall_int8.mlmodelc/model.mil",
    "SenseVoiceSmall_int8.mlmodelc/weights/weight.bin",
    "vocab.json",
];

const SOURCE: &str = "70514a3da51f1160f51d18449dab6128bbd4928b";

pub(super) fn check_manifest(data: &[u8]) -> Result<()> {
    let v: Value = serde_json::from_slice(data).map_err(io)?;
    if v["provider"] != CHOICE
        || v["contract"].as_u64() != Some(1)
        || v["sourceRevision"] != SOURCE
        || v["license"] != "Apache-2.0"
    {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn unavailable() -> Error {
    Error::new(
        "COREML_COMPONENT",
        "Apple 芯片加速转写模型不可用。请在「模型与组件」检查安装，或手动切回 ONNX CPU。",
    )
}

pub(super) fn supported_macos() -> bool {
    static MAJOR: OnceLock<Option<u32>> = OnceLock::new();
    MAJOR
        .get_or_init(|| {
            let output = Command::new("/usr/bin/sw_vers")
                .arg("-productVersion")
                .output()
                .ok()?;
            if !output.status.success() {
                return None;
            }
            std::str::from_utf8(&output.stdout)
                .ok()?
                .trim()
                .split('.')
                .next()?
                .parse()
                .ok()
        })
        .is_some_and(|major| major >= 15)
}

fn program() -> Result<PathBuf> {
    if !cfg!(all(target_os = "macos", target_arch = "aarch64"))
        || (!crate::distribution::PUBLIC && !super::dev_borrow::ENABLED)
        || !supported_macos()
    {
        return Err(unavailable());
    }
    worker_bundle::coreml_packaged_for(&std::env::current_exe().map_err(io)?)?
        .ok_or_else(unavailable)
}

pub(super) fn available() -> bool {
    github::production_dependency_source(github::BASE) && program().is_ok()
}

pub(super) fn native_source(input: Option<&str>) -> Result<String> {
    if !available() || input.is_some_and(|value| value != github::BASE) {
        return Err(unavailable());
    }
    // No other host, archive mirror or authenticated fallback for this model.
    Ok(github::BASE.into())
}

pub(super) fn check_source(id: &str, input: Option<&str>) -> Result<()> {
    if id == SLOT {
        native_source(input)?;
    }
    Ok(())
}

pub(super) fn catalog_row(dir: &Path, result: &mut Value, source: &str) -> Result<()> {
    if source != github::BASE || !available() {
        return Ok(());
    }
    let row = result["models"]
        .as_array_mut()
        .and_then(|rows| rows.iter_mut().find(|row| row["id"] == SLOT))
        .ok_or_else(invalid)?;
    let mut transfer = Transfer {
        dir,
        id: SLOT,
        source: github::BASE,
        done: 0,
        total: 0,
        batch: false,
    };
    store_catalog_plan(row, transfer.install(true, false, None));
    Ok(())
}

fn store_catalog_plan(row: &mut Value, inspected: Result<Option<Value>>) {
    match inspected {
        // A single-model inspection already returns its direct plan.
        Ok(Some(info)) => row["available"] = info,
        Err(error) => row["error"] = json!(error),
        _ => {}
    }
}

fn regular(p: &Path) -> Result<fs::Metadata> {
    fs::symlink_metadata(p)
        .ok()
        .filter(|m| m.is_file())
        .ok_or_else(invalid)
}

#[cfg(unix)]
fn layout(dir: &Path) -> Result<(PathBuf, String)> {
    use std::os::unix::fs::MetadataExt;
    let tree = dir.join("model");
    for relative in [
        "",
        "SenseVoicePreprocessor.mlmodelc",
        "SenseVoicePreprocessor.mlmodelc/analytics",
        "SenseVoicePreprocessor.mlmodelc/weights",
        "SenseVoiceSmall_int8.mlmodelc",
        "SenseVoiceSmall_int8.mlmodelc/analytics",
        "SenseVoiceSmall_int8.mlmodelc/weights",
    ] {
        let relative = Path::new(relative);
        let folder = tree.join(relative);
        if !fs::symlink_metadata(&folder).map_err(io)?.is_dir() {
            return Err(invalid());
        }
        let expected: std::collections::BTreeSet<_> = PATHS
            .iter()
            .filter_map(|name| Path::new(name).strip_prefix(relative).ok()?.iter().next())
            .map(|name| name.to_owned())
            .collect();
        let actual: std::collections::BTreeSet<_> = fs::read_dir(&folder)
            .map_err(io)?
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<std::io::Result<_>>()
            .map_err(io)?;
        if actual != expected {
            return Err(invalid());
        }
    }
    let mut hash = Sha256::new();
    hash.update(dir.as_os_str().as_encoded_bytes());
    for (name, relative) in FILES.into_iter().zip(PATHS) {
        let source = regular(&dir.join(name))?;
        let full = tree.join(relative);
        let copy = regular(&full)?;
        if full.canonicalize().map_err(io)? != full
            || source.ino() != copy.ino()
            || source.dev() != copy.dev()
        {
            return Err(invalid());
        }
    }
    for name in FILES
        .into_iter()
        .chain(["manifest.json", "signature", "public.pem"])
    {
        let m = regular(&dir.join(name))?;
        for v in [
            m.dev(),
            m.ino(),
            m.len(),
            m.mtime() as u64,
            m.mtime_nsec() as u64,
            m.ctime() as u64,
            m.ctime_nsec() as u64,
        ] {
            hash.update(v.to_le_bytes());
        }
    }
    Ok((tree, format_hash(hash.finalize())))
}

#[cfg(not(unix))]
fn layout(_: &Path) -> Result<(PathBuf, String)> {
    Err(unavailable())
}

fn format_hash(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn materialize(dir: &Path) -> Result<PathBuf> {
    let tree = dir.join("model");
    fs::create_dir(&tree).map_err(io)?;
    for (source, target) in FILES.into_iter().zip(PATHS) {
        regular(&dir.join(source))?;
        let path = tree.join(target);
        fs::create_dir_all(path.parent().ok_or_else(invalid)?).map_err(io)?;
        fs::hard_link(dir.join(source), &path).map_err(io)?;
    }
    layout(dir).map(|(p, _)| p)
}

fn probe(path: &Path, model: &Path) -> Result<()> {
    let mut child = Command::new(path)
        .arg("--check-model")
        .arg(model)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(io)?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(exit)) if exit.success() => return Ok(()),
            Ok(None) if start.elapsed() < Duration::from_secs(150) => {
                std::thread::sleep(Duration::from_millis(50));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(unavailable());
            }
        }
    }
}

pub(super) fn admit_staging(dir: &Path) -> Result<()> {
    let model = materialize(dir)?;
    probe(&program()?, &model)
}

pub(super) struct Ready {
    pub program: PathBuf,
    pub model: PathBuf,
    pub version: String,
    pub identity: String,
}

pub(super) fn verified(dir: &Path, trust: &[u8]) -> Result<Ready> {
    static VERIFIED: Mutex<VecDeque<(String, String)>> = Mutex::new(VecDeque::new());
    let program = program()?;
    let folder = current(dir, SLOT).ok_or_else(unavailable)?;
    if folder.canonicalize().map_err(io)? != folder {
        return Err(invalid());
    }
    let (model, stamp) = layout(&folder)?;
    let key = format!("{stamp}:{}", format_hash(Sha256::digest(trust)));
    let cached = VERIFIED
        .lock()
        .map_err(io)?
        .iter()
        .find(|v| v.0 == key)
        .cloned();
    let version = if let Some((_, version)) = cached {
        version
    } else {
        let package = verified_package(SLOT, &folder, trust)?;
        let manifest = fs::read(folder.join("manifest.json")).map_err(io)?;
        if super::dev_borrow::ENABLED {
            super::dev_borrow::check_purpose(&manifest)?;
        } else {
            crate::distribution::check_model_scope(SLOT, &manifest)?;
        }
        check_manifest(&manifest)?;
        if !package.files.iter().map(|d| d.name.as_str()).eq(FILES)
            || semver::Version::parse(&package.version).is_err()
            || layout(&folder)?.1 != stamp
        {
            return Err(invalid());
        }
        let mut verified = VERIFIED.lock().map_err(io)?;
        if verified.len() >= 8 {
            verified.pop_front();
        }
        verified.push_back((key, package.version.clone()));
        package.version
    };
    Ok(Ready {
        program,
        model,
        version,
        identity: stamp,
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn inspect_plan_remains_downloadable_before_model_install() {
        let manifest =
            include_bytes!("../../../scripts/native-speech/coreml/production-manifest.json");
        check_manifest(manifest).unwrap();
        let package = serde_json::from_slice::<Package>(manifest).unwrap();
        let mut plan = models::plans(&package, "https://example.invalid/dependencies");
        let plan = plan[SLOT].take();
        assert_eq!(plan["urls"].as_array().unwrap().len(), FILES.len());
        assert!(plan["download"].as_u64().unwrap() > 0);

        let mut row = json!({"id": SLOT, "installed": false, "bytes": 0});
        store_catalog_plan(&mut row, Ok(Some(plan.clone())));
        assert_eq!(row["available"], plan);
        assert_eq!(row["installed"], false);

        let mut row = json!({"id": SLOT, "installed": false});
        store_catalog_plan(&mut row, Err(invalid()));
        assert!(row["available"].is_null());
        assert_eq!(row["error"]["code"], "COMPONENT_INVALID");
    }

    #[test]
    fn only_the_pinned_official_provider_and_contract_are_allowed() {
        let source = json!({"provider": CHOICE, "contract": 1, "sourceRevision": SOURCE, "license": "Apache-2.0"});
        assert!(check_manifest(source.to_string().as_bytes()).is_ok());
        for (field, altered) in [
            ("provider", json!("onnx-cpu")),
            ("contract", json!(2)),
            ("sourceRevision", json!("experimental")),
            ("license", json!("reference-only")),
        ] {
            let mut wrong = source.clone();
            wrong[field] = altered;
            assert!(check_manifest(wrong.to_string().as_bytes()).is_err());
        }
    }

    #[test]
    fn provider_preserves_single_copy_and_rejects_replaced_model_files() {
        let raw = tempfile::tempdir().unwrap();
        let dir = raw.path().canonicalize().unwrap();
        for name in FILES
            .into_iter()
            .chain(["manifest.json", "signature", "public.pem"])
        {
            fs::write(dir.join(name), name).unwrap();
        }
        let nested = materialize(&dir).unwrap();
        for (name, path) in FILES.into_iter().zip(PATHS) {
            assert_eq!(fs::read(nested.join(path)).unwrap(), name.as_bytes());
        }
        let extra = nested.join("SenseVoiceSmall_int8.mlmodelc/extra");
        fs::write(&extra, b"unexpected").unwrap();
        assert!(layout(&dir).is_err());
        fs::remove_file(extra).unwrap();
        let fingerprint = layout(&dir).unwrap().1;
        fs::write(dir.join(FILES[0]), b"changed").unwrap();
        assert_ne!(layout(&dir).unwrap().1, fingerprint);
        fs::remove_file(nested.join(PATHS[0])).unwrap();
        fs::write(nested.join(PATHS[0]), b"new file").unwrap();
        assert!(layout(&dir).is_err());
    }
}
