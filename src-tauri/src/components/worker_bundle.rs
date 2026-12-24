//! A versioned executable capsule from the app-owned adapter and two verified libraries.
use super::{Entry, Package, digest, io};
use crate::live::{Error, Result};
use serde::Deserialize;
use std::{
    collections::VecDeque,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

const EMBEDDED: &str = env!("HATECUT_CLIENT_SPEECH_METADATA");
pub(crate) const ENABLED: bool = super::MANAGED && !EMBEDDED.is_empty();
pub(super) const LIBRARIES: [&str; 2] = ["libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib"];
const WORKER: &str = "podcast-speech";
const COREML_WORKER: &str = "podcast-coreml-asr";
const CACHE: &str = "speech-programs-v1";

#[derive(Clone, Deserialize)]
struct Fingerprint {
    size: u64,
    sha256: String,
}

#[derive(Clone, Deserialize)]
struct Library {
    name: String,
    #[serde(flatten)]
    file: Fingerprint,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Spec {
    schema: usize,
    app_version: String,
    arch: String,
    worker: Fingerprint,
    #[serde(rename = "coreML")]
    core_ml: Option<Fingerprint>,
    libraries: Vec<Library>,
}

fn unavailable() -> Error {
    Error::new(
        "COMPONENT_WORKER",
        "此版本的语音程序或兼容运行库不完整，请检查组件或刷新配套命令行。",
    )
}

fn spec() -> Result<Spec> {
    let spec: Spec = serde_json::from_str(EMBEDDED).map_err(|_| unavailable())?;
    spec.validate(std::env::consts::ARCH, env!("CARGO_PKG_VERSION"))?;
    Ok(spec)
}

impl Fingerprint {
    fn valid(&self) -> bool {
        (1..=100_000_000).contains(&self.size)
            && self.sha256.len() == 64
            && self
                .sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }
}

impl Spec {
    fn validate(&self, arch: &str, version: &str) -> Result<()> {
        if self.schema != 1
            || self.arch != arch
            || self.app_version != version
            || !self.worker.valid()
            || self
                .core_ml
                .as_ref()
                .is_some_and(|f| arch != "aarch64" || !f.valid())
            || !self
                .libraries
                .iter()
                .map(|lib| lib.name.as_str())
                .eq(LIBRARIES)
            || self.libraries.iter().any(|lib| !lib.file.valid())
        {
            return Err(unavailable());
        }
        Ok(())
    }

    fn matches_package(&self, package: &Package) -> Result<()> {
        if package.arch != self.arch
            || !self.libraries.iter().all(|library| {
                package
                    .files
                    .iter()
                    .filter(|entry| library.matches(entry))
                    .count()
                    == 1
            })
        {
            return Err(unavailable());
        }
        Ok(())
    }
}

impl Library {
    fn matches(&self, entry: &Entry) -> bool {
        entry.name == self.name && entry.size == self.file.size && entry.sha256 == self.file.sha256
    }
}

pub(super) fn matches_package(package: &Package) -> Result<()> {
    if ENABLED {
        spec()?.matches_package(package)?;
    }
    Ok(())
}

// The verified toolchain chooses exact libraries. Runtime verification repeats
// after a file changes, without reading large dylibs on each audio operation.
#[cfg(unix)]
type FileStamp = (u64, u64, u64, i64, i64, i64, i64);
#[cfg(not(unix))]
type FileStamp = (PathBuf, std::time::SystemTime, u64);
fn stamp(path: &Path, bytes: u64) -> Result<FileStamp> {
    let m = fs::symlink_metadata(path).map_err(io)?;
    if !m.is_file() || m.len() != bytes {
        return Err(unavailable());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok((
            m.dev(),
            m.ino(),
            m.len(),
            m.mtime(),
            m.mtime_nsec(),
            m.ctime(),
            m.ctime_nsec(),
        ))
    }
    #[cfg(not(unix))]
    {
        Ok((path.to_owned(), m.modified().map_err(io)?, m.len()))
    }
}

fn verify_file(path: &Path, expected: &Fingerprint) -> Result<()> {
    type Key = (FileStamp, String);
    static CHECKED: Mutex<VecDeque<Key>> = Mutex::new(VecDeque::new());
    let key = (stamp(path, expected.size)?, expected.sha256.clone());
    if CHECKED.lock().map_err(io)?.contains(&key) {
        return Ok(());
    }
    if digest(path)? != expected.sha256 || stamp(path, expected.size)? != key.0 {
        return Err(unavailable());
    }
    let mut cache = CHECKED.lock().map_err(io)?;
    if cache.len() >= 32 {
        cache.pop_front();
    }
    cache.push_back(key);
    Ok(())
}

fn in_app_bundle(cli: &Path) -> bool {
    cli.parent().is_some_and(|dir| {
        dir.ends_with("Contents/MacOS")
            && dir
                .parent()
                .and_then(Path::parent)
                .is_some_and(|p| p.extension().is_some_and(|ext| ext == "app"))
    })
}

fn worker_path(cli: &Path, spec: &Spec, bundled: bool) -> PathBuf {
    let root = cli.with_file_name("PodcastSpeech");
    if bundled {
        root.join(WORKER)
    } else {
        root.join(&spec.worker.sha256).join(WORKER)
    }
}

fn program_file(cli: &Path, spec: &Spec) -> Result<PathBuf> {
    let file = worker_path(cli, spec, in_app_bundle(cli));
    if !fs::symlink_metadata(file.parent().ok_or_else(unavailable)?).is_ok_and(|m| m.is_dir())
        || !fs::symlink_metadata(cli.with_file_name("PodcastSpeech")).is_ok_and(|m| m.is_dir())
    {
        return Err(unavailable());
    }
    verify_file(&file, &spec.worker)?;
    Ok(file)
}

// Both the packaged CLI and the copied standalone CLI resolve their own
// version-bound worker beside themselves; neither guesses the other copy.
pub(crate) fn packaged_for(cli: &Path) -> Result<Option<PathBuf>> {
    if !ENABLED {
        return Ok(None);
    }
    program_file(cli, &spec()?).map(Some)
}

pub(crate) fn standalone_destination(cli: &Path) -> Result<Option<PathBuf>> {
    if !ENABLED {
        return Ok(None);
    }
    Ok(Some(worker_path(cli, &spec()?, false)))
}

// Optional app-owned worker. A dedicated fingerprint ensures that a copied CLI
// only sees the helper built for its own application version.
fn coreml_path(cli: &Path, expected: &Fingerprint, bundled: bool) -> PathBuf {
    let root = cli.with_file_name("PodcastSpeech");
    if bundled {
        root.join(COREML_WORKER)
    } else {
        root.join(&expected.sha256).join(COREML_WORKER)
    }
}

pub(crate) fn coreml_packaged_for(cli: &Path) -> Result<Option<PathBuf>> {
    if !ENABLED {
        return Ok(None);
    }
    let Some(expected) = spec()?.core_ml else {
        return Ok(None);
    };
    let path = coreml_path(cli, &expected, in_app_bundle(cli));
    if !fs::symlink_metadata(path.parent().ok_or_else(unavailable)?).is_ok_and(|m| m.is_dir())
        || !fs::symlink_metadata(cli.with_file_name("PodcastSpeech")).is_ok_and(|m| m.is_dir())
    {
        return Err(unavailable());
    }
    verify_file(&path, &expected)?;
    Ok(Some(path))
}

pub(crate) fn coreml_standalone_destination(cli: &Path) -> Result<Option<PathBuf>> {
    if !ENABLED {
        return Ok(None);
    }
    Ok(spec()?
        .core_ml
        .map(|expected| coreml_path(cli, &expected, false)))
}

pub(super) fn fingerprint() -> Result<Option<String>> {
    if !ENABLED {
        return Ok(None);
    }
    Ok(Some(spec()?.worker.sha256))
}

fn verify_capsule(dir: &Path, spec: &Spec) -> Result<PathBuf> {
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir())
        || fs::read_dir(dir).map_err(io)?.count() != 3
    {
        return Err(unavailable());
    }
    let worker = dir.join(WORKER);
    verify_file(&worker, &spec.worker)?;
    for lib in &spec.libraries {
        verify_file(&dir.join(&lib.name), &lib.file)?;
    }
    Ok(worker)
}

fn own_directory(path: &Path) -> Result<()> {
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(e)
            if e.kind() == std::io::ErrorKind::AlreadyExists
                && fs::symlink_metadata(path).is_ok_and(|m| m.is_dir()) =>
        {
            Ok(())
        }
        Err(e) => Err(io(e)),
    }
}

fn cache_path(runtime: &Path) -> Result<PathBuf> {
    let dir = runtime.parent().ok_or_else(unavailable)?;
    let name = runtime
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| name.starts_with("runtime-libs-v1-"))
        .ok_or_else(unavailable)?;
    Ok(dir.join(CACHE).join(name))
}

fn cache_for(runtime: &Path) -> Result<PathBuf> {
    let root = cache_path(runtime)?;
    own_directory(root.parent().ok_or_else(unavailable)?)?;
    own_directory(&root)?;
    Ok(root)
}

fn assemble(source: &Path, runtime: &Path, spec: &Spec) -> Result<PathBuf> {
    if !fs::symlink_metadata(runtime).is_ok_and(|m| m.is_dir()) {
        return Err(unavailable());
    }
    verify_file(source, &spec.worker)?;
    let names = fs::read_dir(runtime)
        .map_err(io)?
        .map(|entry| {
            let entry = entry.map_err(io)?;
            if !entry.file_type().map_err(io)?.is_file() {
                return Err(unavailable());
            }
            Ok(entry.file_name())
        })
        .collect::<Result<std::collections::BTreeSet<_>>>()?;
    let allowed = LIBRARIES
        .into_iter()
        .chain(["manifest.json", "signature", "public.pem"])
        .map(std::ffi::OsString::from)
        .collect();
    if names != allowed {
        // Two libraries plus the original signed manifest, signature and public key.
        // An extra downloaded worker is not silently accepted.
        return Err(unavailable());
    }
    for lib in &spec.libraries {
        verify_file(&runtime.join(&lib.name), &lib.file)?;
    }
    let cache = cache_for(runtime)?;
    let destination = cache.join(&spec.worker.sha256);
    match fs::symlink_metadata(&destination) {
        Ok(_) => return verify_capsule(&destination, spec),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(io(e)),
    }
    let stage = tempfile::Builder::new()
        .prefix(".new-")
        .tempdir_in(&cache)
        .map_err(io)?;
    fs::copy(source, stage.path().join(WORKER)).map_err(io)?;
    for lib in &spec.libraries {
        // The store and capsule have the same parent filesystem. Hardlinks
        // preserve already-validated contents without a second library copy.
        fs::hard_link(runtime.join(&lib.name), stage.path().join(&lib.name)).map_err(io)?;
    }
    verify_capsule(stage.path(), spec)?;
    match fs::rename(stage.path(), &destination) {
        Ok(()) => {}
        Err(_) if fs::symlink_metadata(&destination).is_ok_and(|m| m.is_dir()) => {}
        Err(e) => return Err(io(e)),
    }
    verify_capsule(&destination, spec)
}

pub(super) fn borrowed_program(runtime: &Path) -> Result<PathBuf> {
    // The dev wrapper linked only against this exact verified generation.
    // Do not build a capsule (which would otherwise write beside the runtime).
    if !super::dev_borrow::ENABLED || runtime != Path::new(env!("HATECUT_CLIENT_DEV_RUNTIME")) {
        return Err(unavailable());
    }
    let spec = spec()?;
    program_file(&std::env::current_exe().map_err(io)?, &spec)
}

pub(super) fn program(runtime: &Path) -> Result<PathBuf> {
    if !ENABLED {
        return Ok(runtime.join(WORKER));
    }
    let spec = spec()?;
    let executable = std::env::current_exe().map_err(io)?;
    let worker = program_file(&executable, &spec)?;
    assemble(&worker, runtime, &spec)
}

pub(super) fn remove_capsules(runtime: &Path) -> Result<()> {
    if !ENABLED {
        return Ok(());
    }
    let root = cache_path(runtime)?;
    let parent = root.parent().ok_or_else(unavailable)?;
    match fs::symlink_metadata(parent) {
        Ok(info) if info.is_dir() => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        _ => return Err(unavailable()),
    }
    match fs::symlink_metadata(&root) {
        Ok(info) if info.is_dir() => fs::remove_dir_all(root).map_err(io),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err(unavailable()),
    }
}

pub(super) fn reuse_legacy_libraries(dir: &Path, stage: &Path, package: &Package) -> Result<bool> {
    if !ENABLED {
        return Ok(false);
    }
    let spec = spec()?;
    spec.matches_package(package)?;
    let legacy = (|| {
        let pointer = dir.join("runtime.active");
        if !fs::symlink_metadata(&pointer).ok()?.is_file() {
            return None;
        }
        let name = fs::read_to_string(pointer).ok()?;
        (name.starts_with("runtime-")
            && !name.starts_with("runtime-libs-v1-")
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        .then(|| dir.join(name))
    })()
    .or_else(|| super::current(dir, "speech"));
    let Some(legacy) = legacy.filter(|path| fs::symlink_metadata(path).is_ok_and(|m| m.is_dir()))
    else {
        return Ok(false);
    };
    if spec
        .libraries
        .iter()
        .any(|lib| verify_file(&legacy.join(&lib.name), &lib.file).is_err())
    {
        return Ok(false);
    }
    for lib in &spec.libraries {
        // Never load the legacy executable or implicitly trust its installed
        // metadata. The freshly verified package authorizes these exact bytes.
        fs::hard_link(legacy.join(&lib.name), stage.join(&lib.name)).map_err(io)?;
        verify_file(&stage.join(&lib.name), &lib.file)?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    fn bytes(value: &[u8]) -> Fingerprint {
        let sha256 = Sha256::digest(value)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Fingerprint {
            size: value.len() as u64,
            sha256,
        }
    }

    fn fixture(worker: &[u8]) -> Spec {
        Spec {
            schema: 1,
            app_version: "1.2.3".into(),
            arch: "aarch64".into(),
            worker: bytes(worker),
            core_ml: None,
            libraries: LIBRARIES
                .iter()
                .map(|name| Library {
                    name: name.to_string(),
                    file: bytes(name.as_bytes()),
                })
                .collect(),
        }
    }

    fn setup(dir: &Path) -> PathBuf {
        let runtime = dir.join("runtime-libs-v1-fixture");
        fs::create_dir(&runtime).unwrap();
        for name in LIBRARIES
            .into_iter()
            .chain(["manifest.json", "signature", "public.pem"])
        {
            fs::write(runtime.join(name), name).unwrap();
        }
        runtime
    }

    #[test]
    fn optional_coreml_worker_is_arm_only_and_has_distinct_content_address() {
        let mut spec = fixture(b"shared ONNX");
        let optional = bytes(b"app-owned Core ML");
        spec.core_ml = Some(optional.clone());
        assert!(spec.validate("aarch64", "1.2.3").is_ok());
        spec.arch = "x86_64".into();
        assert!(spec.validate("x86_64", "1.2.3").is_err());
        let cli = Path::new("/test/podcastctl");
        let path = coreml_path(cli, &optional, false);
        assert!(path.ends_with(Path::new(&optional.sha256).join(COREML_WORKER)));
        assert_ne!(path, worker_path(cli, &spec, false));
    }

    #[test]
    fn validates_exact_architecture_version_library_inventory_and_digest() {
        let mut spec = fixture(b"app owns this worker");
        assert!(spec.validate("aarch64", "1.2.3").is_ok());
        assert!(spec.validate("x86_64", "1.2.3").is_err());
        assert!(spec.validate("aarch64", "1.2.4").is_err());
        let mut signed = Package {
            id: "speech".into(),
            version: "0.1.0".into(),
            arch: "aarch64".into(),
            files: spec
                .libraries
                .iter()
                .map(|lib| Entry {
                    name: lib.name.clone(),
                    packed: 10,
                    size: lib.file.size,
                    sha256: lib.file.sha256.clone(),
                })
                .collect(),
        };
        assert!(spec.matches_package(&signed).is_ok());
        signed.files[1].sha256 = "0".repeat(64);
        assert!(spec.matches_package(&signed).is_err());
        signed.files.pop();
        assert!(spec.matches_package(&signed).is_err());
        signed.arch = "x86_64".into();
        assert!(spec.matches_package(&signed).is_err());
        spec.libraries.push(spec.libraries[0].clone());
        assert!(spec.validate("aarch64", "1.2.3").is_err());
    }

    #[test]
    fn capsule_build_uses_only_the_bundled_worker_and_reuses_verified_library_inodes() {
        let tmp = tempfile::tempdir().unwrap();
        let rt = setup(tmp.path());
        let a = tmp.path().join("worker-a");
        let b = tmp.path().join("worker-b");
        fs::write(&a, b"compiled app A").unwrap();
        fs::write(&b, b"compiled app B").unwrap();
        let a_spec = fixture(b"compiled app A");
        let b_spec = fixture(b"compiled app B");
        let first = assemble(&a, &rt, &a_spec).unwrap();
        assert_eq!(first, assemble(&a, &rt, &a_spec).unwrap());
        let second = assemble(&b, &rt, &b_spec).unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read(&first).unwrap(), b"compiled app A");
        assert_eq!(fs::read(&second).unwrap(), b"compiled app B");
        for lib in LIBRARIES {
            let metadata = fs::metadata(rt.join(lib)).unwrap();
            let other = fs::metadata(second.parent().unwrap().join(lib)).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                assert_eq!(metadata.ino(), other.ino());
            }
            assert_eq!(metadata.len(), other.len());
        }
        let extra = rt.join("podcast-speech");
        fs::write(&extra, b"legacy downloaded executable").unwrap();
        assert!(assemble(&b, &rt, &b_spec).is_err());
        fs::remove_file(extra).unwrap();
        let library = rt.join(LIBRARIES[0]);
        fs::write(&library, b"wrong bytes").unwrap();
        assert!(assemble(&b, &rt, &b_spec).is_err());
        fs::remove_file(&library).unwrap();
        assert!(assemble(&b, &rt, &b_spec).is_err());
        assert_eq!(fs::read(&second).unwrap(), b"compiled app B");
    }

    #[test]
    fn standalone_disallows_other_app_versions_and_flat_legacy_worker() {
        let tmp = tempfile::tempdir().unwrap();
        let cli = tmp.path().join("podcastctl");
        let spec = fixture(b"correct worker");
        let flat = worker_path(&cli, &spec, true);
        fs::create_dir(flat.parent().unwrap()).unwrap();
        fs::write(&flat, b"correct worker").unwrap();
        assert!(program_file(&cli, &spec).is_err());
        let dest = worker_path(&cli, &spec, false);
        fs::create_dir(dest.parent().unwrap()).unwrap();
        fs::write(&dest, b"other worker").unwrap();
        assert!(program_file(&cli, &spec).is_err());
        fs::write(&dest, b"correct worker").unwrap();
        assert_eq!(program_file(&cli, &spec).unwrap(), dest);
    }
}
