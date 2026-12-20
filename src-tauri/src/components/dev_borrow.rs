//! The development launcher can borrow a signed, installed public model set.
//! This is a reader, not a second component store or installation source.
use super::*;
use crate::speech::Profiles;
use std::collections::VecDeque;
use std::sync::Mutex;

pub(crate) const ENABLED: bool = cfg!(all(debug_assertions, target_os = "macos"))
    && !env!("HATECUT_CLIENT_DEV_REUSE").is_empty();
const TRUST: &str = include_str!("dev-production-key.sha256");
const BASE: [&str; 5] = ["runtime", "sensevoice", "align", "vad", "punctuate"];
const ONNX: &str = "onnx-cpu";
const PREFERENCE: &str = "dev-borrow-asr";
const METADATA: [&str; 3] = ["manifest.json", "public.pem", "signature"];

fn missing() -> Error {
    Error::new(
        "DEV_MODELS_MISSING",
        "未找到可复用的正式版模型。请先在正式版安装。",
    )
}

fn unavailable(id: &str) -> Error {
    Error::new(
        "DEV_MODELS_INCOMPATIBLE",
        format!("无法使用正式版的 {id}。请检查正式版模型安装，或重新启动开发版以准备配套程序。"),
    )
}

fn store() -> Result<PathBuf> {
    let home = std::env::home_dir()
        .ok_or_else(missing)?
        .canonicalize()
        .map_err(io)?;
    let dir = home.join("Library/Application Support/com.hatecut.desktop/components");
    if !dir.exists() {
        return Err(missing());
    }
    canonical_directory(&dir)?;
    Ok(dir)
}

fn canonical_directory(path: &Path) -> Result<()> {
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_dir())
        || path.canonicalize().map_err(io)? != path
    {
        return Err(invalid());
    }
    Ok(())
}

fn file(path: &Path, ceiling: u64) -> Result<fs::Metadata> {
    fs::symlink_metadata(path)
        .ok()
        .filter(|m| m.is_file() && m.len() <= ceiling)
        .ok_or_else(invalid)
}

fn current(root: &Path, id: &str) -> Result<PathBuf> {
    let key = if id == "runtime" {
        "runtime-libs-v1"
    } else {
        id
    };
    let pointer = root.join(format!("{key}.active"));
    file(&pointer, 160)?;
    let name = fs::read_to_string(&pointer).map_err(io)?;
    let prefix = format!("{key}-");
    if !name.starts_with(&prefix)
        || name.len() == prefix.len()
        || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(invalid());
    }
    let path = root.join(name);
    canonical_directory(&path)?;
    Ok(path)
}

fn shared_lock(root: &Path) -> Result<File> {
    // The installed store's existing operation lock also protects replacing
    // an active generation. Open it without CREATE, WRITE or TRUNCATE.
    let lock = root.join("lock");
    file(&lock, 4096)?;
    let file = File::open(lock).map_err(io)?;
    file.try_lock_shared()
        .map_err(|_| Error::new("COMPONENT_BUSY", "正式版正在更改组件，请稍后重新检查。"))?;
    Ok(file)
}

pub(super) fn usage_guard() -> Result<Option<File>> {
    match store() {
        Ok(dir) if dir.join("runtime-libs-v1.active").exists() => shared_lock(&dir).map(Some),
        Ok(_) => Ok(None),
        Err(e) if e.code == "DEV_MODELS_MISSING" => Ok(None),
        Err(e) => Err(e),
    }
}

pub(super) fn check_purpose(data: &[u8]) -> Result<()> {
    if serde_json::from_slice::<Value>(data).map_err(io)?["purpose"] != "production" {
        return Err(invalid());
    }
    Ok(())
}

fn public_key(dir: &Path) -> Result<Vec<u8>> {
    let key = dir.join("public.pem");
    file(&key, 4096)?;
    let contents = fs::read(key).map_err(io)?;
    let fingerprint: String = Sha256::digest(&contents)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if fingerprint != TRUST.trim() {
        return Err(invalid());
    }
    Ok(contents)
}

fn stamp(path: &Path, id: &str) -> Result<Vec<fs::Metadata>> {
    METADATA
        .iter()
        .chain(names(id)?)
        .map(|name| file(&path.join(name), 4_000_000_000))
        .collect()
}

#[cfg(unix)]
fn file_stamp(meta: fs::Metadata) -> (u64, u64, u64, i64, i64, i64, i64) {
    use std::os::unix::fs::MetadataExt;
    (
        meta.dev(),
        meta.ino(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec(),
    )
}

#[cfg(not(unix))]
fn file_stamp(meta: fs::Metadata) -> (u64, Option<std::time::SystemTime>) {
    (meta.len(), meta.modified().ok())
}

#[derive(Clone)]
struct Slot {
    dir: PathBuf,
    version: String,
    bytes: u64,
}

fn inspect(root: &Path, id: &str) -> Result<Slot> {
    type Stamp = Vec<(PathBuf, String)>;
    static CACHE: Mutex<VecDeque<(Stamp, Slot)>> = Mutex::new(VecDeque::new());
    let dir = current(root, id)?;
    let key = || -> Result<Stamp> {
        Ok(stamp(&dir, id)?
            .into_iter()
            .map(|meta| (dir.clone(), format!("{id}:{:?}", file_stamp(meta))))
            .collect())
    };
    let before = key()?;
    if let Some((_, saved)) = CACHE.lock().map_err(io)?.iter().find(|(k, _)| k == &before) {
        return Ok(saved.clone());
    }
    let manifest = dir.join("manifest.json");
    file(&manifest, 65536)?;
    check_purpose(&fs::read(manifest).map_err(io)?)?;
    let pkg = verified_package(id, &dir, &public_key(&dir)?)?;
    if key()? != before || semver::Version::parse(&pkg.version).is_err() {
        return Err(invalid());
    }
    let names = names(id)?;
    let slot = Slot {
        dir,
        version: pkg.version,
        bytes: pkg
            .files
            .iter()
            .filter(|e| names.contains(&e.name.as_str()))
            .map(|e| e.size)
            .sum(),
    };
    let mut cache = CACHE.lock().map_err(io)?;
    if cache.len() >= 32 {
        cache.pop_front();
    }
    cache.push_back((before, slot.clone()));
    Ok(slot)
}

fn coreml_supported() -> bool {
    cfg!(all(target_os = "macos", target_arch = "aarch64")) && coreml::supported_macos()
}

fn selection(dev: &Path, root: &Path) -> &'static str {
    let marker = dev.join(PREFERENCE);
    match file(&marker, 32)
        .ok()
        .and_then(|_| fs::read_to_string(marker).ok())
        .as_deref()
    {
        Some(coreml::CHOICE) => coreml::SLOT,
        Some(ONNX) => "sensevoice",
        _ if coreml_supported() && root.join("sensevoice-coreml.active").exists() => coreml::SLOT,
        _ => "sensevoice",
    }
}

fn model(root: &Path) -> Result<(Slot, coreml::Ready)> {
    if !coreml_supported() {
        return Err(coreml::unavailable());
    }
    let dir = current(root, coreml::SLOT)?;
    let ready = coreml::verified(root, &public_key(&dir)?)?;
    if current(root, coreml::SLOT)? != dir {
        return Err(invalid());
    }
    let pkg: Package =
        serde_json::from_slice(&fs::read(dir.join("manifest.json")).map_err(io)?).map_err(io)?;
    let bytes = pkg.files.iter().map(|file| file.size).sum();
    Ok((
        Slot {
            dir,
            version: ready.version.clone(),
            bytes,
        },
        ready,
    ))
}

pub(crate) fn effective() -> Result<Profiles> {
    let target = root()?;
    let formal = store()?;
    let _lease = shared_lock(&formal)?;
    build_profiles(&formal, selection(&target, &formal))
}

fn build_profiles(formal: &Path, selected: &str) -> Result<Profiles> {
    let slot = |id| inspect(formal, id).map_err(|_| unavailable(id));
    let runtime = slot("runtime")?;
    let program =
        worker_bundle::borrowed_program(&runtime.dir).map_err(|_| unavailable("runtime"))?;
    let align = slot("align")?;
    let vad = slot("vad")?;
    let sensevoice = (selected != coreml::SLOT)
        .then(|| slot("sensevoice"))
        .transpose()?;
    let punc = if formal.join("punctuate.active").exists() {
        Some(slot("punctuate")?)
    } else {
        None
    };
    let mut profiles = Profiles::from_native(profiles::Route {
        identity: format!(
            "开发复用 · 原生 ONNX · {} · {}",
            runtime.version,
            worker_bundle::fingerprint()?.as_deref().unwrap_or_default()
        )
        .into(),
        runtime: runtime.dir,
        program: Some(program),
        sensevoice: sensevoice.map(|s| s.dir),
        align: Some(align.dir),
        vad: Some(vad.dir),
        punctuate: punc.map(|s| s.dir),
    });
    if selected == coreml::SLOT {
        let (_, ready) = model(formal)?;
        profiles.use_coreml(ready.program, ready.model, &ready.version, &ready.identity);
    }
    Ok(profiles)
}

fn row(id: &str, result: Option<Slot>) -> Value {
    let version = result.as_ref().map(|s| &s.version);
    json!({"id":id,"installed":result.is_some(),"borrowed":result.is_some(),
        "version":version,"bytes":result.as_ref().map_or(0, |s| s.bytes)})
}

fn data(dir: &Path, is_catalog: bool) -> Value {
    let formal = store();
    let selected = formal.as_ref().map_or("sensevoice", |f| selection(dir, f));
    let mut issue = None;
    let slots = formal
        .and_then(|f| {
            let _lease = shared_lock(&f)?;
            let mut slots = BASE.map(|id| inspect(&f, id).ok()).to_vec();
            if slots[0]
                .as_ref()
                .is_some_and(|s| worker_bundle::borrowed_program(&s.dir).is_err())
            {
                slots[0] = None;
            }
            slots.push(model(&f).ok().map(|(s, _)| s));
            if let Err(e) = build_profiles(&f, selected) {
                issue = Some(e.message);
            }
            Ok(slots)
        })
        .unwrap_or_else(|e| {
            issue = Some(e.message);
            vec![None; 6]
        });
    let common = [0, 2, 3].into_iter().all(|i| slots[i].is_some());
    let asr_index = if selected == coreml::SLOT { 5 } else { 1 };
    let ready = issue.is_none() && common && slots[asr_index].is_some();
    if is_catalog {
        let mut rows: Vec<Value> = BASE
            .into_iter()
            .enumerate()
            .map(|(i, id)| row(id, slots[i].clone()))
            .collect();
        if coreml_supported() {
            rows.push(row(coreml::SLOT, slots[5].clone()));
        }
        return json!({"models":rows,"source":"","override":false,"asrModel":selected,
            "devReuse":{"ready":ready,"issue":issue}});
    }
    let selected = if asr_index == 5 { coreml::CHOICE } else { ONNX };
    let profiles: Vec<Value> = [("原生 ONNX · CPU", ONNX, 1), ("Apple 芯片加速转写 · Core ML", coreml::CHOICE, 5)]
        .into_iter().filter_map(|(name,id,index)| slots[index].as_ref().filter(|_| common)
            .map(|slot| json!({"name":name,"id":id,"version":slot.version,"worker":"开发复用","managed":id==ONNX,"punctuation":slots[4].is_some()})))
        .collect();
    json!({"profiles":profiles,"current":ready.then_some(selected),"asrSelection":selected,
        "asrReady":ready,"nativeReady":common,"coremlSupported":coreml_supported(),
        "onnxInstalled":slots[1].is_some(),"fallback":false})
}

fn preference_path(dir: &Path) -> Result<PathBuf> {
    // Check the nearest existing parent before creating anything. A redirected
    // development support directory must not create or replace formal state.
    let existing = dir
        .ancestors()
        .find(|p| fs::symlink_metadata(p).is_ok())
        .ok_or_else(invalid)?;
    canonical_directory(existing)?;
    fs::create_dir_all(dir).map_err(io)?;
    canonical_directory(dir)?;
    let marker = dir.join(PREFERENCE);
    if fs::symlink_metadata(&marker).is_ok_and(|m| !m.is_file()) {
        return Err(invalid());
    }
    Ok(marker)
}

pub(super) fn action(dir: &Path, op: &str, id: &str, input: Option<&str>) -> Result<Value> {
    match (op, id, input) {
        ("list" | "catalog" | "profiles", "", None) => Ok(data(dir, op != "profiles")),
        ("select" | "activate", selected @ (ONNX | coreml::CHOICE), None) => {
            let formal = store()?;
            let _lease = shared_lock(&formal)?;
            build_profiles(
                &formal,
                if selected == ONNX {
                    "sensevoice"
                } else {
                    coreml::SLOT
                },
            )?;
            atomic(&preference_path(dir)?, selected.as_bytes())?;
            Ok(data(dir, false))
        }
        _ => Err(Error::new(
            "DEV_MODELS_READ_ONLY",
            "开发版只读复用正式版组件。请在正式版管理安装、修复和移除。",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn borrowed_catalog_rejects_direct_writes_before_creating_paths() {
        let temp = tempfile::tempdir().unwrap();
        let dev = temp.path().join("absent-development-root");
        for cmd in [
            "install", "remove", "repair", "update", "setup", "pause", "inspect",
        ] {
            assert_eq!(
                action(&dev, cmd, "runtime", None).unwrap_err().code,
                "DEV_MODELS_READ_ONLY"
            );
        }
        assert!(!dev.exists());
    }

    #[cfg(unix)]
    #[test]
    fn redirected_dev_state_cannot_create_preferences_in_formal_store() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let formal = root.join("formal");
        fs::create_dir(&formal).unwrap();
        std::os::unix::fs::symlink(&formal, root.join("development")).unwrap();
        assert!(preference_path(&root.join("development/components")).is_err());
        assert!(!formal.join("components").exists());
    }

    #[cfg(unix)]
    #[test]
    fn borrow_uses_existing_regular_pointer_and_never_creates_a_formal_lock() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        fs::create_dir(root.join("runtime-libs-v1-sample")).unwrap();
        let pointer = root.join("runtime-libs-v1.active");
        fs::write(&pointer, "../not-a-runtime").unwrap();
        assert!(current(&root, "runtime").is_err());
        fs::write(&pointer, "runtime-libs-v1-sample").unwrap();
        assert_eq!(
            current(&root, "runtime").unwrap(),
            root.join("runtime-libs-v1-sample")
        );
        assert!(shared_lock(&root).is_err());
        assert!(!root.join("lock").exists());
        fs::write(root.join("lock"), []).unwrap();
        let borrow = shared_lock(&root).unwrap();
        assert!(operation_lock(&root).is_err());
        drop(borrow);
        assert!(operation_lock(&root).is_ok());
        assert!(check_purpose(br#"{"purpose":"reference-only"}"#).is_err());
        assert!(check_purpose(br#"{"purpose":"production"}"#).is_ok());
    }
}
