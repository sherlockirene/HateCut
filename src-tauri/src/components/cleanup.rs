//! Optional, data-only BERT component. Never part of speech setup or upgrades.
use super::*;
use crate::storage::{Stamp, check};
use std::sync::Mutex;
const SLOT: &str = "cleanup";
static VERIFIED: Mutex<Option<Vec<Stamp>>> = Mutex::new(None);

pub(crate) const VERSION: &str = "db67b6283d60e7190b32a6b8a8a87c87a6c1375a";
const BASE: &str = "https://huggingface.co/atjsh/llmlingua-2-js-bert-base-multilingual-cased-meetingbank-onnx-v4/resolve";
const FILES: [(&str, &str, u64, &str); 2] = [
    (
        "cleanup.onnx",
        "onnx/model_int8.onnx",
        178094385,
        "a1268c6b428fe7e3efe217a0cd62fd2a0051fbf8c70aaa20806e2024164809d3",
    ),
    (
        "tokenizer.json",
        "tokenizer.json",
        2919362,
        "bf1b59b7b11c95f194f51708d918eea378e09d05f84c0e1656dc5180e8117088",
    ),
];
fn folder() -> Result<PathBuf> {
    let path = crate::distribution::AppDirs::current()?
        .data
        .join("optional-cleanup");
    check(&path)?;
    Ok(path)
}
fn valid(dir: &Path) -> Result<bool> {
    let mut files = Vec::new();
    for (name, _, bytes, _) in FILES {
        let path = dir.join(name);
        check(&path)?;
        if !path.is_file() || size(&path) != bytes {
            return Ok(false);
        }
        files.push(Stamp::ordinary(&path)?);
    }
    let mut previous = VERIFIED.lock().map_err(|_| invalid())?;
    if previous.as_ref() == Some(&files) {
        return Ok(true);
    }
    for (stamp, (_, _, _, hash)) in files.iter().zip(FILES) {
        if digest(&stamp.path)? != hash {
            return Ok(false);
        }
        stamp.verify()?;
    }
    *previous = Some(files);
    Ok(true)
}
fn asset(name: &str) -> String {
    format!("cleanup-llmlingua2-v4-{name}")
}

fn partial(dir: &Path, name: &str) -> Result<PathBuf> {
    let file = dir.join(format!("{}.part", asset(name)));
    check(&file)?;
    if file.exists() {
        Stamp::ordinary(&file)?;
    }
    Ok(file)
}

fn lock(dir: &Path) -> Result<File> {
    check(&dir.join("lock"))?;
    fs::create_dir_all(dir).map_err(io)?;
    operation_lock(dir)
}
fn reader(dir: &Path) -> Result<File> {
    let path = dir.join("lock");
    check(&path)?;
    let f = File::open(path).map_err(io)?;
    f.try_lock_shared()
        .map_err(|_| Error::new("COMPONENT_BUSY", "口癖组件正在变更。"))?;
    Ok(f)
}
pub(crate) fn acquire() -> Result<(File, PathBuf)> {
    let dir = folder()?;
    if !dir.exists() {
        return Err(invalid());
    }
    let guard = reader(&dir)?;
    let active = dir.join(VERSION);
    if !valid(&active)? {
        return Err(invalid());
    }
    Ok((guard, active))
}
fn install(dir: &Path, input: Option<&str>) -> Result<()> {
    let tmp = tempfile::tempdir_in(dir).map_err(io)?;
    let mut transfer = Transfer {
        dir,
        id: SLOT,
        source: github::SPEECH_DEPENDENCIES,
        done: 0,
        total: FILES.iter().map(|f| f.2).sum(),
        batch: false,
    };
    let fallback = format!("{BASE}/{VERSION}");
    for (name, remote, bytes, _) in FILES {
        let dest = tmp.path().join(name);
        if let Some(source) = input {
            let file = Path::new(source).join(name);
            check(&file)?;
            if !file.is_file() || size(&file) != bytes {
                return Err(invalid());
            }
            fs::copy(file, dest).map_err(io)?;
        } else {
            let file = partial(dir, name)?;
            transfer.source = github::SPEECH_DEPENDENCIES;
            transfer.progress(size(&file))?;
            if let Err(error) = transfer.fetch(&asset(name), &file, bytes, true) {
                if error.code != "COMPONENT_SOURCE" {
                    return Err(error);
                }
                transfer.source = &fallback;
                transfer.fetch(remote, &file, bytes, true)?;
            }
            transfer.stage(bytes, "verify")?;
            if size(&file) != bytes {
                let _ = fs::remove_file(&file);
                return Err(invalid());
            }
            fs::copy(&file, &dest).map_err(io)?;
        }
        transfer.done += bytes;
    }
    if !valid(tmp.path())? {
        if input.is_none() {
            for (name, ..) in FILES {
                if let Ok(file) = partial(dir, name) {
                    let _ = fs::remove_file(file);
                }
            }
        }
        return Err(Error::new(
            "CLEANUP_DIGEST",
            "口癖模型校验失败，原安装未更改。",
        ));
    }
    let active = dir.join(VERSION);
    let old = tmp.path().with_extension("previous");
    check(&active)?;
    let replaced = active.exists();
    if replaced {
        fs::rename(&active, &old).map_err(io)?
    }
    if let Err(e) = fs::rename(tmp.path(), &active) {
        if replaced {
            fs::rename(old, active).map_err(io)?
        }
        return Err(io(e));
    }
    if replaced {
        remove(&old)?
    }
    Ok(())
}
fn remove(dir: &Path) -> Result<()> {
    for (name, ..) in FILES {
        let file = dir.join(name);
        check(&file)?;
        if file.is_file() {
            fs::remove_file(file).map_err(io)?
        }
    }
    if dir.exists() {
        fs::remove_dir(dir).map_err(io)?
    }
    Ok(())
}
pub(super) fn action(op: &str, input: Option<&str>) -> Result<Value> {
    let dir = folder()?;
    let active = dir.join(VERSION);
    let progress = dir.join("cleanup.progress");
    if op == "progress" && input.is_none() {
        check(&progress)?;
        if size(&progress) > 4096 {
            return Err(invalid());
        }
        return Ok(fs::read(progress)
            .ok()
            .and_then(|v| serde_json::from_slice(&v).ok())
            .unwrap_or(Value::Null));
    }
    let _guard = lock(&dir)?;
    match op {
        "inspect" if input.is_none() => {}
        "install" | "repair" | "update" => {
            let result = install(&dir, input);
            let _ = fs::remove_file(progress);
            result?;
        }
        "remove" if input.is_none() => remove(&active)?,
        _ => return Err(invalid()),
    }
    if op != "inspect" {
        for (name, ..) in FILES {
            if let Ok(file) = partial(&dir, name) {
                let _ = fs::remove_file(file);
            }
        }
    }
    Ok(
        json!({"id":"cleanup","version":"LLMLingua-2 · INT8 v4","installed":valid(&active)?,"present":active.exists(),"bytes":FILES.iter().map(|f|f.2).sum::<u64>()}),
    )
}

#[test]
fn damaged_payload_does_not_replace_existing_files() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    assert_eq!(asset("cleanup.onnx"), "cleanup-llmlingua2-v4-cleanup.onnx");
    let interrupted = partial(&root, "cleanup.onnx").unwrap();
    fs::write(&interrupted, b"partial").unwrap();
    let marker = Stamp::ordinary(&interrupted).unwrap();
    fs::rename(&interrupted, root.join("old")).unwrap();
    fs::write(&interrupted, b"changed").unwrap();
    assert!(marker.verify().is_err());
    let active = root.join(VERSION);
    fs::create_dir(&active).unwrap();
    fs::write(active.join("cleanup.onnx"), b"existing").unwrap();
    assert!(!valid(&active).unwrap());
    assert!(install(&root, active.to_str()).is_err());
    assert_eq!(fs::read(active.join("cleanup.onnx")).unwrap(), b"existing");
    let _lease = lock(&root).unwrap();
    assert!(lock(&root).is_err());
    assert!(reader(&root).is_err());
    drop(_lease);
    let _first = reader(&root).unwrap();
    let _second = reader(&root).unwrap();
    assert!(lock(&root).is_err());
}
