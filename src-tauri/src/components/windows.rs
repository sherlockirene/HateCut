//! Only platform-independent models are shared with the Mac release.
//! The executable always comes from the current Windows installation.
use super::*;
use crate::{speech::Profiles, storage::check};

pub(crate) mod device;
const SLOT: &str = "win-speech";
const FILES: [&str; 5] = [
    "model.int8.onnx",
    "tokens.txt",
    "align.onnx",
    "punc.onnx",
    "vad.onnx",
];
const LOCK: &str = include_str!("../../../scripts/native-speech/neutral-speech.lock.json");

#[cfg(windows)]
pub(super) fn curl(dest: &Path) -> Result<Command> {
    let mut cmd = crate::github::system_curl().map_err(|_| source_error())?;
    cmd.current_dir(dest.parent().ok_or_else(invalid)?);
    Ok(cmd)
}

pub(super) fn worker() -> Option<PathBuf> {
    let path = std::env::current_exe()
        .ok()?
        .with_file_name("PodcastSpeech")
        .join("podcast-speech.exe");
    #[cfg(windows)]
    if !path.is_file() {
        return crate::agent::windows_bundle::speech();
    }
    path.is_file().then_some(path)
}

pub(crate) fn download_dir(root: &Path) -> PathBuf {
    root.join("windows-speech")
}

pub(crate) fn download_paths(dir: &Path) -> Result<Vec<PathBuf>> {
    Ok(manifest()?
        .iter()
        .map(|entry| part_path(dir, SLOT, entry, None))
        .collect())
}

fn directory() -> Result<PathBuf> {
    let path = download_dir(&root()?);
    check(&path)?;
    Ok(path)
}

fn asset_name(e: &Entry) -> String {
    let group = if e.name == "punc.onnx" {
        "punctuate"
    } else {
        "speech"
    };
    format!("speech-production-0.1.0-{group}-{}.gz", e.name)
}

fn manifest() -> Result<Vec<Entry>> {
    let lock: Value = serde_json::from_str(LOCK).map_err(io)?;
    let mut package: Package = serde_json::from_value(
        lock["manifests"]["speech-production-0.1.1-arm64-speech.json"].clone(),
    )
    .map_err(io)?;
    let punctuation: Package = serde_json::from_value(
        lock["manifests"]["speech-production-0.1.1-arm64-punctuate.json"].clone(),
    )
    .map_err(io)?;
    package.files.extend(punctuation.files);
    FILES
        .iter()
        .map(|name| {
            package
                .files
                .iter()
                .find(|e| e.name == *name)
                .cloned()
                .map(|mut entry| {
                    if entry.name == "vad.onnx" {
                        entry.packed = entry.size;
                    }
                    entry
                })
                .ok_or_else(invalid)
        })
        .collect()
}

fn check_model_file(path: &Path) -> Result<()> {
    check(path)?;
    if path.try_exists().map_err(io)? {
        crate::storage::Stamp::ordinary(path)?;
    }
    Ok(())
}

fn selected(dir: &Path) -> Result<Option<PathBuf>> {
    let marker = pointer(dir, SLOT);
    check_model_file(&marker)?;
    if !marker.exists() {
        return Ok(None);
    }
    let path = current(dir, SLOT).ok_or_else(invalid)?;
    check(&path)?;
    for name in FILES {
        check_model_file(&path.join(name))?;
    }
    Ok(Some(path))
}

fn complete(path: &Path, files: &[Entry]) -> bool {
    files.iter().all(|e| size(&path.join(&e.name)) == e.size)
}

pub(crate) fn profiles() -> Result<Option<Profiles>> {
    let Some(worker) = worker() else {
        return Ok(None);
    };
    let Some(path) = selected(&directory()?)? else {
        return Ok(None);
    };
    let files = manifest()?;
    if !complete(&path, &files[..3]) {
        return Ok(None);
    }
    Ok(Some(native_profiles(worker, &path, &files)))
}

fn vad_ready(path: &Path, e: &Entry) -> bool {
    let model = path.join(&e.name);
    size(&model) == e.size && digest(&model).is_ok_and(|d| d == e.sha256)
}

fn native_profiles(worker: PathBuf, path: &Path, files: &[Entry]) -> Profiles {
    let vad = vad_ready(path, &files[4]);
    let punctuation = complete(path, &files[3..4]);
    let mut profiles = Profiles::from_native(profiles::Route {
        runtime: path.into(),
        program: Some(worker),
        sensevoice: Some(path.into()),
        align: Some(path.into()),
        vad: vad.then(|| path.into()),
        punctuate: punctuation.then(|| path.into()),
        identity: format!(
            "Windows ONNX · {} · {} · vad={vad} · punctuation={punctuation}",
            &files[0].sha256[..12],
            &files[2].sha256[..12]
        )
        .into(),
    });
    profiles.transcribe.windows_device = true;
    profiles.align.windows_device = true;
    // Retain existing model identities across upgrades and optional changes.
    profiles.transcribe.model = format!("SenseVoiceSmall ONNX / {}", files[0].sha256);
    profiles.align.model = format!("fa-zh ONNX / {}", files[2].sha256);
    if let Some(p) = &mut profiles.punctuate {
        p.model = format!("CT-Transformer ONNX / {}", files[3].sha256);
    }
    if let Some(v) = &mut profiles.vad {
        v.model = format!("Silero VAD v6 ONNX / {}", files[4].sha256);
    }
    profiles
}

fn lease(dir: &Path, exclusive: bool) -> Result<File> {
    let path = dir.join("usage");
    check(&path)?;
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(io)?;
    if exclusive {
        file.try_lock()
    } else {
        file.try_lock_shared()
    }
    .map_err(|_| Error::new("COMPONENT_BUSY", "模型正在使用中，请稍后重试。"))?;
    Ok(file)
}

pub(super) fn usage() -> Result<Option<File>> {
    let dir = directory()?;
    if !dir.exists() {
        return Ok(None);
    }
    lease(&dir, false).map(Some)
}

fn probe(worker: &Path, path: &Path, files: &[Entry]) -> Result<()> {
    for entry in files {
        let mode = match entry.name.as_str() {
            "model.int8.onnx" => "--check",
            "align.onnx" => "--check-align",
            "punc.onnx" => "--check-punctuate",
            "vad.onnx" => "--check-vad",
            "tokens.txt" => continue,
            _ => return Err(invalid()),
        };
        let mut command = crate::background_command(worker);
        if !command
            .arg(mode)
            .arg(path)
            .stdin(Stdio::null())
            .status()
            .map_err(io)?
            .success()
        {
            return Err(Error::new(
                "COMPONENT_INVALID",
                "无法加载语音模型，请检查安装包或修复模型。",
            ));
        }
    }
    Ok(())
}

fn offline_directory(input: &str) -> Result<PathBuf> {
    let path = Path::new(input);
    if !path.is_absolute() {
        return Err(source_error());
    }
    #[cfg(windows)]
    {
        use ::windows::Win32::System::WindowsProgramming::{DRIVE_FIXED, DRIVE_REMOVABLE};
        use ::windows::{Win32::Storage::FileSystem::GetDriveTypeW, core::HSTRING};
        use std::path::{Component, Prefix};
        let Some(Component::Prefix(prefix)) = dunce::simplified(path).components().next() else {
            return Err(source_error());
        };
        let Prefix::Disk(letter) = prefix.kind() else {
            return Err(source_error());
        };
        let root = HSTRING::from(format!("{}:\\", char::from(letter)));
        // SAFETY: root is a live, null-terminated drive root.
        if !matches!(
            unsafe { GetDriveTypeW(&root) },
            DRIVE_FIXED | DRIVE_REMOVABLE
        ) {
            return Err(source_error());
        }
    }
    check(path)?;
    if !path.is_dir() {
        return Err(source_error());
    }
    Ok(path.into())
}

fn copy_payload(source: &Path, dest: &Path, e: &Entry) -> Result<()> {
    check_model_file(source)?;
    let reader = crate::storage::open_regular(source, File::options().read(true))
        .map_err(|_| source_error())?;
    if reader.metadata().map_err(io)?.len() != e.size {
        return Err(invalid());
    }
    let mut target = File::create_new(dest).map_err(io)?;
    let copied = std::io::copy(&mut reader.take(e.size + 1), &mut target).map_err(io)?;
    drop(target);
    if copied != e.size || digest(dest)? != e.sha256 {
        return Err(invalid());
    }
    Ok(())
}

fn check_generation(path: &Path) -> Result<()> {
    for entry in fs::read_dir(path).map_err(io)? {
        let file = entry.map_err(io)?.path();
        if !file
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|s| FILES.contains(&s))
        {
            return Err(invalid());
        }
        check_model_file(&file)?;
    }
    Ok(())
}

// Keep unrelated models intact while switching a two-file recognizer atomically.
fn retain_other_models(old: &Path, stage: &Path, targets: &[Entry]) -> Result<()> {
    check_generation(old)?;
    for name in FILES {
        let src = old.join(name);
        if !targets.iter().any(|e| e.name == name) && src.try_exists().map_err(io)? {
            fs::copy(src, stage.join(name)).map_err(io)?;
        }
    }
    Ok(())
}

fn activate_generation(dir: &Path, stage: tempfile::TempDir, old: Option<&Path>) -> Result<()> {
    if let Some(path) = old {
        check_generation(path)?;
    }
    let leaf = stage
        .path()
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(invalid)?;
    atomic(&pointer(dir, SLOT), leaf.as_bytes())?;
    let _ = stage.keep();
    if let Some(path) = old {
        clean(path)?;
    }
    Ok(())
}

fn remove_core(dir: &Path, old: &Path, targets: &[Entry]) -> Result<()> {
    let stage = tempfile::Builder::new()
        .prefix("win-speech-")
        .tempdir_in(dir)
        .map_err(io)?;
    retain_other_models(old, stage.path(), targets)?;
    if fs::read_dir(stage.path()).map_err(io)?.next().is_none() {
        fs::remove_file(pointer(dir, SLOT)).map_err(io)?;
        return clean(old);
    }
    activate_generation(dir, stage, Some(old))
}

fn install(
    dir: &Path,
    worker: &Path,
    files: &[Entry],
    old: Option<&Path>,
    offline: Option<&Path>,
) -> Result<()> {
    let mut transfer = Transfer {
        dir,
        id: SLOT,
        source: offline
            .and_then(Path::to_str)
            .unwrap_or(github::SPEECH_DEPENDENCIES),
        done: 0,
        total: files.iter().map(|e| e.packed).sum(),
        batch: false,
    };
    let stage = transfer.stage_dir()?;
    let lock: Value = serde_json::from_str(LOCK).map_err(io)?;
    for e in files {
        check_pause(dir, SLOT, false)?;
        if let Some(previous) = old {
            let original = previous.join(&e.name);
            if size(&original) == e.size && digest(&original)? == e.sha256 {
                let target = stage.path().join(&e.name);
                fs::copy(&original, &target).map_err(io)?;
                if digest(&target)? != e.sha256 {
                    return Err(invalid());
                }
                transfer.done += e.packed;
                continue;
            }
        }
        if let Some(source) = offline {
            transfer.progress(0)?;
            copy_payload(&source.join(&e.name), &stage.path().join(&e.name), e)?;
            transfer.done += e.packed;
            continue;
        }
        let part = part_path(dir, SLOT, e, None);
        check_model_file(&part)?;
        if size(&part) > e.packed {
            fs::remove_file(&part).map_err(io)?;
        }
        transfer.progress(0)?;
        if e.name == "vad.onnx" {
            transfer.fetch_payload("speech", e, None)?;
            transfer.stage_vad(&part, stage.path(), e)?;
            continue;
        }
        let name = asset_name(e);
        transfer.fetch(&name, &part, e.packed, true)?;
        transfer.stage(e.packed, "verify")?;
        if digest(&part)?
            != lock["retainProduction"][&name]["sha256"]
                .as_str()
                .ok_or_else(invalid)?
        {
            fs::remove_file(part).map_err(io)?;
            return Err(invalid());
        }
        transfer.unpack(&part, &stage.path().join(&e.name), e)?;
        transfer.done += e.packed;
    }
    check_pause(dir, SLOT, false)?;
    transfer.stage(0, "load")?;
    probe(worker, stage.path(), files)?;
    check_pause(dir, SLOT, false)?;
    let _use = lease(dir, true)?;
    if let [e] = files
        && let Some(path) = old
    {
        let target = path.join(&e.name);
        check(&target)?;
        fs::rename(stage.path().join(&e.name), target).map_err(io)?;
        if offline.is_none() {
            let _ = fs::remove_file(part_path(dir, SLOT, e, None));
        }
        return Ok(());
    }
    if files.len() < FILES.len()
        && let Some(previous) = old
    {
        retain_other_models(previous, stage.path(), files)?;
    }
    activate_generation(dir, stage, old)?;
    for e in files {
        if offline.is_none() {
            let _ = fs::remove_file(part_path(dir, SLOT, e, None));
        }
    }
    Ok(())
}

// Never recursively delete unexpected files in the user's data directory.
fn clean(path: &Path) -> Result<()> {
    check_generation(path)?;
    for name in FILES {
        let file = path.join(name);
        check(&file)?;
        if file.exists() {
            fs::remove_file(file).map_err(io)?;
        }
    }
    if path.exists() {
        fs::remove_dir(path).map_err(io)?;
    }
    Ok(())
}

pub(super) fn action(
    worker: &Path,
    op: &str,
    id: &str,
    input: Option<&str>,
) -> Result<Option<Value>> {
    if op == "select" && input.is_none() {
        device::select(
            &directory()?,
            id,
            std::env::var_os("PODCAST_SPEECH_CONFIG").is_some()
                || Profiles::default_path().is_some_and(|p| p.exists()),
        )?;
        return action(worker, "list", "", None);
    }
    let offline = input.map(offline_directory).transpose()?;
    if op == "pause" && id == "setup" {
        let dir = directory()?;
        fs::create_dir_all(&dir).map_err(io)?;
        let pause = dir.join(format!("{SLOT}.pause"));
        check(&pause)?;
        atomic(&pause, b"")?;
        return action(worker, "list", "", None);
    }
    let optional = matches!(id, "vad" | "punctuate");
    let range = match id {
        "sensevoice" => Some(0..2),
        "align" => Some(2..3),
        "punctuate" => Some(3..4),
        "vad" => Some(4..5),
        _ => None,
    };
    if !matches!(
        op,
        "list" | "catalog" | "profiles" | "install" | "setup" | "repair" | "remove"
    ) || !(id == "speech"
        || (range.is_some() && matches!(op, "install" | "repair" | "remove"))
        || (id.is_empty() && matches!(op, "list" | "catalog" | "profiles" | "setup")))
    {
        return Ok(None);
    }
    let dir = directory()?;
    let files = manifest()?;
    let custom = std::env::var_os("PODCAST_SPEECH_CONFIG").is_some()
        || Profiles::default_path().is_some_and(|p| p.exists());
    let progress = dir.join("win-speech.progress");
    check(&progress)?;
    if matches!(op, "install" | "setup" | "repair" | "remove") {
        if custom && op != "remove" {
            return Err(Error::new(
                "PROFILE_OVERRIDE",
                "已指定自定义配置，请先备份并移走配置后重试。",
            ));
        }
        fs::create_dir_all(&dir).map_err(io)?;
        check(&dir.join("lock"))?;
        let _lock = operation_lock(&dir)?;
        let pause = dir.join(format!("{SLOT}.pause"));
        check(&pause)?;
        if pause.exists() {
            fs::remove_file(pause).map_err(io)?;
        }
        let old = selected(&dir)?;
        if let (Some(source), Some(active)) = (&offline, &old) {
            let source = source.canonicalize().map_err(io)?;
            let active = active.canonicalize().map_err(io)?;
            if source
                .to_string_lossy()
                .eq_ignore_ascii_case(&active.to_string_lossy())
            {
                return Err(source_error());
            }
        }
        let targets = range.clone().map_or(files.as_slice(), |i| &files[i]);
        if optional && op != "remove" && !old.as_ref().is_some_and(|p| complete(p, &files[..3])) {
            return Err(Error::new(
                "COMPONENT_DEPENDENCY",
                "请先安装转写与字级对齐模型。",
            ));
        }
        if op == "remove" {
            let _use = lease(&dir, true)?;
            if let Some(path) = old {
                if matches!(id, "sensevoice" | "align") {
                    remove_core(&dir, &path, targets)?;
                } else if optional {
                    let file = path.join(&targets[0].name);
                    if file.exists() {
                        fs::remove_file(file).map_err(io)?;
                    }
                } else {
                    clean(&path)?;
                    fs::remove_file(pointer(&dir, SLOT)).map_err(io)?;
                }
            }
            for e in targets {
                let part = part_path(&dir, SLOT, e, None);
                check_model_file(&part)?;
                if part.exists() {
                    fs::remove_file(part).map_err(io)?;
                }
            }
        } else {
            let result = install(&dir, worker, targets, old.as_deref(), offline.as_deref());
            let _ = fs::remove_file(&progress);
            result?;
        }
    }
    let path = selected(&dir)?;
    let installed = path.as_ref().is_some_and(|p| complete(p, &files[..3]));
    let vad = path.as_ref().is_some_and(|p| vad_ready(p, &files[4]));
    if op == "profiles" {
        return Ok(Some(
            json!({"profiles":[],"vadReady":vad && installed && !custom,"nativeReady":installed && !custom,"asrReady":installed && !custom,"coremlSupported":false,"onnxInstalled":installed,"override":custom}),
        ));
    }
    let progress = fs::read(progress)
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok());
    let bytes = |name: &str| path.as_ref().map_or(0, |p| size(&p.join(name)));
    let row = |id: &str, entries: &[Entry]| {
        let optional = matches!(id, "vad" | "punctuate");
        let base_ready = installed;
        let installed = if id == "vad" {
            vad
        } else {
            path.as_ref().is_some_and(|p| complete(p, entries))
        };
        let blocked = if id == "speech" {
            None
        } else if custom {
            Some("当前使用自定义配置")
        } else if optional && !base_ready && !installed {
            Some("请先安装转写与字级对齐模型")
        } else {
            None
        };
        let actions: &[&str] = if blocked.is_some() {
            &[]
        } else if installed && optional && !base_ready {
            &["remove"]
        } else if installed {
            &["repair", "remove"]
        } else {
            &["install"]
        };

        let repair = path.is_some() && !installed && entries.iter().any(|e| bytes(&e.name) > 0);
        let urls: Vec<_> = entries
            .iter()
            .map(|e| {
                if e.name == "vad.onnx" {
                    models::vad_url()
                } else {
                    format!("{}/{}", github::SPEECH_DEPENDENCIES, asset_name(e))
                }
            })
            .collect();
        let packed = entries.iter().map(|e| e.packed).sum::<u64>();
        let size = entries.iter().map(|e| e.size).sum::<u64>();
        json!({"id":id,"installed":installed,"bytes":entries.iter().map(|e|bytes(&e.name)).sum::<u64>(),
        "actions":actions,"dependencies":if optional {vec!["speech"]} else {vec![]},"actionBlocked":blocked,
        "needsRepair":repair,"version":installed.then_some("0.1.0"),
        "available":{"version":"0.1.0","urls":urls,"download":packed,"bytes":size,"required":size+packed}})
    };
    Ok(Some(
        json!({"source":input.unwrap_or(""),"override":custom,"hasSpeechPreference":false,
        "items":[row("speech",&files)],
        "models":[row("sensevoice",&files[..2]),row("align",&files[2..3]),row("vad",&files[4..]),row("punctuate",&files[3..4])],
        "windowsSpeech":{"inference":device::describe(&dir),"installed":installed,"vadReady":vad,"needsRepair":path.is_some() && !installed,
        "download":files.iter().map(|e|e.packed).sum::<u64>(),"progress":progress}}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_directory_keeps_punctuation_without_vad_and_rejects_bad_detector() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        let mut files = manifest().unwrap();
        for e in &mut files {
            e.size = 4;
            fs::write(path.join(&e.name), b"data").unwrap();
        }
        let detector = path.join("vad.onnx");
        files[4].sha256 = digest(&detector).unwrap();
        let load = || native_profiles("podcast-speech.exe".into(), path, &files);
        assert!(load().managed_native());
        let before = load().transcribe.model;
        fs::write(&detector, b"oops").unwrap();
        assert!(load().vad.is_none());
        fs::remove_file(detector).unwrap();
        assert!(load().punctuate.is_some());
        assert!(!load().managed_native());
        assert_eq!(load().transcribe.model, before);
        fs::remove_file(path.join("punc.onnx")).unwrap();
        assert!(load().punctuate.is_none());
    }

    #[test]
    fn pause_preserves_download_and_prevents_activation() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().canonicalize().unwrap();
        let files = manifest().unwrap();
        let part = part_path(&dir, SLOT, &files[0], None);
        fs::write(&part, b"partial").unwrap();
        atomic(&dir.join(format!("{SLOT}.pause")), b"").unwrap();
        let error = install(&dir, &dir, &files, None, None).unwrap_err();
        assert_eq!(error.code, "COMPONENT_PAUSED");
        assert_eq!(fs::read(part).unwrap(), b"partial");
        assert!(selected(&dir).unwrap().is_none());
    }

    #[test]
    fn only_pinned_model_data_and_no_executables() {
        let files = manifest().unwrap();
        let lock: Value = serde_json::from_str(LOCK).unwrap();
        assert_eq!(files.len(), 5);
        assert_eq!(files[3].name, "punc.onnx");
        for e in files {
            if e.name == "vad.onnx" {
                assert_eq!(e.packed, e.size);
                assert_eq!(
                    e.sha256,
                    "4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2"
                );
                continue;
            }
            let asset = asset_name(&e);
            let packed = &lock["retainProduction"][asset];
            assert_eq!(packed["size"], e.packed);
            assert_eq!(packed["sha256"].as_str().unwrap().len(), 64);
            assert!(e.size > 0 && FILES.contains(&e.name.as_str()));
        }
    }

    #[test]
    fn failed_repair_preserves_active_generation_and_usage_blocks_removal() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().canonicalize().unwrap();
        let files = [manifest().unwrap().remove(1)]; // Small vocabulary archive, same verification path.
        let path = dir.join("win-speech-original");
        fs::create_dir(&path).unwrap();
        atomic(&pointer(&dir, SLOT), b"win-speech-original").unwrap();
        let part = part_path(&dir, SLOT, &files[0], None);
        File::create(&part)
            .unwrap()
            .set_len(files[0].packed)
            .unwrap();
        assert_eq!(
            install(&dir, Path::new("missing"), &files, Some(&path), None)
                .unwrap_err()
                .code,
            "COMPONENT_INVALID"
        );
        assert!(!part.exists());
        assert_eq!(selected(&dir).unwrap(), Some(path));
        let guard = lease(&dir, false).unwrap();
        assert_eq!(lease(&dir, true).unwrap_err().code, "COMPONENT_BUSY");
        drop(guard);
        assert!(lease(&dir, true).is_ok());
    }

    #[test]
    fn removal_never_deletes_unknown_files() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path().canonicalize().unwrap();
        fs::write(dir.join("recording.wav"), b"keep").unwrap();
        fs::write(dir.join("tokens.txt"), b"model").unwrap();
        assert!(clean(&dir).is_err());
        assert_eq!(fs::read(dir.join("recording.wav")).unwrap(), b"keep");
    }
}

#[cfg(test)]
mod compatibility {
    use super::*;

    #[test]
    fn active_generation_rejects_hard_linked_model() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let dir = root.join("win-speech-generation");
        fs::create_dir(&dir).unwrap();
        atomic(&pointer(&root, SLOT), b"win-speech-generation").unwrap();
        fs::write(root.join("user"), b"original").unwrap();
        fs::hard_link(root.join("user"), dir.join("tokens.txt")).unwrap();
        assert!(selected(&root).is_err());
        assert_eq!(fs::read(root.join("user")).unwrap(), b"original");
    }
}

#[cfg(test)]
mod offline_tests {
    use super::*;
    #[test]
    fn local_payload_requires_exact_bytes_and_never_consumes_source() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let dir = root.join("离线 模型");
        fs::create_dir(&dir).unwrap();
        let input = dir.join("tokens.txt");
        let dest = root.join("out");
        fs::write(&input, b"abc").unwrap();
        let e = Entry {
            name: "tokens.txt".into(),
            size: 3,
            packed: 3,
            sha256: digest(&input).unwrap(),
        };
        assert!(offline_directory("https://example.invalid").is_err());
        assert!(offline_directory("../models").is_err());
        assert_eq!(offline_directory(dir.to_str().unwrap()).unwrap(), dir);
        copy_payload(&input, &dest, &e).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"abc");
        fs::remove_file(&dest).unwrap();
        fs::write(&input, b"bad").unwrap();
        assert!(copy_payload(&input, &dest, &e).is_err());
        assert_eq!(fs::read(&input).unwrap(), b"bad");
        assert!(copy_payload(&dir.join("missing"), &root.join("missing"), &e).is_err());
    }

    #[test]
    fn individual_removal_preserves_alignment_and_unknown_files_block_switch() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        let old = dir.join("win-speech-old");
        fs::create_dir(&old).unwrap();
        atomic(&pointer(&dir, SLOT), b"win-speech-old").unwrap();
        for name in FILES {
            fs::write(old.join(name), name).unwrap();
        }
        let files = manifest().unwrap();
        fs::write(old.join("user"), b"keep").unwrap();
        assert!(remove_core(&dir, &old, &files[..2]).is_err());
        assert_eq!(selected(&dir).unwrap().unwrap(), old);
        fs::remove_file(old.join("user")).unwrap();
        remove_core(&dir, &old, &files[..2]).unwrap();
        let next = selected(&dir).unwrap().unwrap();
        assert!(!next.join("tokens.txt").exists());
        assert!(!next.join("model.int8.onnx").exists());
        for name in &FILES[2..] {
            assert_eq!(fs::read_to_string(next.join(name)).unwrap(), *name);
        }
    }
}
