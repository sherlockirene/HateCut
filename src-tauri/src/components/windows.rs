//! Only platform-independent models are shared with the Mac release.
//! The executable always comes from the current Windows installation.
use super::*;
use crate::{speech::Profiles, storage::check};

pub(super) const SOURCE: &str =
    "https://github.com/sherlockirene/HateCut/releases/download/dependencies";
const SLOT: &str = "win-speech";
const FILES: [&str; 4] = ["model.int8.onnx", "tokens.txt", "align.onnx", "punc.onnx"];
const LOCK: &str = include_str!("../../../scripts/native-speech/neutral-speech.lock.json");

#[cfg(windows)]
pub(super) fn curl(dest: &Path) -> Result<Command> {
    use std::os::windows::process::CommandExt;
    let root = std::env::var_os("SystemRoot").ok_or_else(source_error)?;
    let mut cmd = Command::new(PathBuf::from(root).join("System32/curl.exe"));
    cmd.creation_flags(0x08000000)
        .current_dir(dest.parent().ok_or_else(invalid)?);
    Ok(cmd)
}

pub(super) fn worker() -> Option<PathBuf> {
    let path = std::env::current_exe()
        .ok()?
        .with_file_name("PodcastSpeech")
        .join("podcast-speech.exe");
    path.is_file().then_some(path)
}

fn directory() -> Result<PathBuf> {
    let path = root()?.join("windows-speech");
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
                .ok_or_else(invalid)
        })
        .collect()
}

fn selected(dir: &Path) -> Result<Option<PathBuf>> {
    let marker = pointer(dir, SLOT);
    check(&marker)?;
    if !marker.exists() {
        return Ok(None);
    }
    let path = current(dir, SLOT).ok_or_else(invalid)?;
    check(&path)?;
    for name in FILES {
        check(&path.join(name))?;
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
        return Err(invalid());
    }
    let profile = |op: &str, name: &str, e: &Entry| {
        json!({
            "program":worker,"args":[op,path],"model":format!("{name} ONNX / {}",e.sha256)
        })
    };
    serde_json::from_value(json!({
        "transcribe":profile("transcribe","SenseVoiceSmall",&files[0]),
        "align":profile("align","fa-zh",&files[2]),
        "punctuate":complete(&path,&files[3..]).then(||profile("punctuate","CT-Transformer",&files[3]))
    }))
    .map(Some)
    .map_err(io)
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

fn probe(worker: &Path, path: &Path) -> Result<()> {
    for mode in ["--check", "--check-align", "--check-punctuate"] {
        let mut command = Command::new(worker);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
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

fn install(dir: &Path, worker: &Path, files: &[Entry], old: Option<&Path>) -> Result<()> {
    let mut transfer = Transfer {
        dir,
        id: SLOT,
        source: SOURCE,
        done: 0,
        total: files.iter().map(|e| e.packed).sum(),
        batch: false,
    };
    let stage = transfer.stage_dir()?;
    let lock: Value = serde_json::from_str(LOCK).map_err(io)?;
    for e in files {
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
        let name = asset_name(e);
        let part = part_path(dir, SLOT, e, None);
        check(&part)?;
        if size(&part) > e.packed {
            fs::remove_file(&part).map_err(io)?;
        }
        transfer.progress(0)?;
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
    probe(worker, stage.path())?;
    check_pause(dir, SLOT, false)?;
    let _use = lease(dir, true)?;
    let leaf = stage
        .path()
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(invalid)?;
    atomic(&pointer(dir, SLOT), leaf.as_bytes())?;
    let _ = stage.keep();
    for e in files {
        let _ = fs::remove_file(part_path(dir, SLOT, e, None));
    }
    if let Some(path) = old {
        clean(path)?;
    }
    Ok(())
}

// Never recursively delete unexpected files in the user's data directory.
fn clean(path: &Path) -> Result<()> {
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

pub(super) fn action(worker: &Path, op: &str, id: &str) -> Result<Option<Value>> {
    if op == "pause" && id == "setup" {
        let dir = directory()?;
        fs::create_dir_all(&dir).map_err(io)?;
        let pause = dir.join(format!("{SLOT}.pause"));
        check(&pause)?;
        atomic(&pause, b"")?;
        return action(worker, "list", "");
    }
    if !matches!(
        op,
        "list" | "catalog" | "profiles" | "install" | "setup" | "repair" | "remove"
    ) || !(id == "speech"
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
        if op == "remove" {
            let _use = lease(&dir, true)?;
            if let Some(path) = old {
                clean(&path)?;
                fs::remove_file(pointer(&dir, SLOT)).map_err(io)?;
            }
            for e in &files {
                let part = part_path(&dir, SLOT, e, None);
                check(&part)?;
                if part.exists() {
                    fs::remove_file(part).map_err(io)?;
                }
            }
        } else {
            let result = install(&dir, worker, &files, old.as_deref());
            let _ = fs::remove_file(&progress);
            result?;
        }
    }
    let path = selected(&dir)?;
    let installed = path.as_ref().is_some_and(|p| complete(p, &files));
    if op == "profiles" {
        let installed = path.as_ref().is_some_and(|p| complete(p, &files[..3]));
        return Ok(Some(
            json!({"profiles":[],"nativeReady":installed && !custom,"asrReady":installed && !custom,"coremlSupported":false,"onnxInstalled":installed,"override":custom}),
        ));
    }
    let progress = fs::read(progress)
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok());
    let bytes = |name: &str| path.as_ref().map_or(0, |p| size(&p.join(name)));
    let row = |id: &str, entries: &[Entry]| {
        let installed = path.as_ref().is_some_and(|p| complete(p, entries));
        let urls: Vec<_> = entries
            .iter()
            .map(|e| format!("{SOURCE}/{}", asset_name(e)))
            .collect();
        let packed = entries.iter().map(|e| e.packed).sum::<u64>();
        let size = entries.iter().map(|e| e.size).sum::<u64>();
        json!({"id":id,"installed":installed,"bytes":entries.iter().map(|e|bytes(&e.name)).sum::<u64>(),
        "needsRepair":path.is_some() && !installed,"version":installed.then_some("0.1.0"),
        "available":{"version":"0.1.0","urls":urls,"download":packed,"bytes":size,"required":size+packed}})
    };
    Ok(Some(
        json!({"source":"","override":custom,"hasSpeechPreference":false,
        "items":[row("speech",&files)],
        "models":[row("sensevoice",&files[..2]),row("align",&files[2..3]),row("punctuate",&files[3..])],
        "windowsSpeech":{"installed":installed,"needsRepair":path.is_some() && !installed,
        "download":files.iter().map(|e|e.packed).sum::<u64>(),"progress":progress}}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pause_preserves_download_and_prevents_activation() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().canonicalize().unwrap();
        let files = manifest().unwrap();
        let part = part_path(&dir, SLOT, &files[0], None);
        fs::write(&part, b"partial").unwrap();
        atomic(&dir.join(format!("{SLOT}.pause")), b"").unwrap();
        let error = install(&dir, &dir, &files, None).unwrap_err();
        assert_eq!(error.code, "COMPONENT_PAUSED");
        assert_eq!(fs::read(part).unwrap(), b"partial");
        assert!(selected(&dir).unwrap().is_none());
    }

    #[test]
    fn only_pinned_model_data_and_no_executables() {
        let files = manifest().unwrap();
        let lock: Value = serde_json::from_str(LOCK).unwrap();
        assert_eq!(files.len(), 4);
        assert_eq!(files[3].name, "punc.onnx");
        for e in files {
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
            install(&dir, Path::new("missing"), &files, Some(&path))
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
