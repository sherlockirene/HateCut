//! Write-ahead undo log for managed files. Call only under the installation lock.
use super::*;
type DigestBytes = [u8; 32];

#[derive(Serialize, Deserialize)]
struct Entry {
    path: PathBuf,
    backup: Option<String>,
    before: Option<DigestBytes>,
    after: Option<DigestBytes>,
}

pub(super) struct Transaction<'a> {
    paths: &'a Paths,
    entries: Vec<Entry>,
}

fn journal(paths: &Paths) -> PathBuf {
    paths.root.join("pending-install.json")
}

fn allowed(paths: &Paths, path: &Path) -> bool {
    if path == paths.cli()
        || path == paths.manifest()
        || SKILL.iter().any(|(name, _)| path == paths.skill.join(name))
        || RETIRED_SKILL_REFERENCES
            .iter()
            .any(|name| path == paths.skill.join(name))
        || crate::media::ffmpeg::TOOL_NAMES
            .iter()
            .any(|name| path == paths.root.join("PodcastMedia").join(name))
    {
        return true;
    }
    let Some(parent) = path.parent() else {
        return false;
    };
    parent.parent() == Some(paths.root.join("PodcastSpeech").as_path())
        && parent
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        && matches!(
            path.file_name().and_then(|s| s.to_str()),
            Some("podcast-speech" | "podcast-coreml-asr")
        )
}

fn backup_path(paths: &Paths, name: &str) -> Result<PathBuf> {
    if !name
        .strip_prefix(".undo-")
        .is_some_and(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        return Err(conflict(&journal(paths)));
    }
    Ok(paths.root.join(name))
}

fn copy(source: &Path, out: &mut File) -> std::io::Result<()> {
    let mut input = File::open(source)?;
    std::io::copy(&mut input, out)?;
    out.set_permissions(input.metadata()?.permissions())
}

impl Transaction<'_> {
    fn save(
        &mut self,
        path: &Path,
        before: Option<DigestBytes>,
        after: Option<DigestBytes>,
    ) -> Result<()> {
        if !allowed(self.paths, path) {
            return Err(conflict(path));
        }
        skill_version::checked_directory(path.parent().ok_or_else(|| conflict(path))?)?;
        if file_digest(path)? != before {
            return Err(conflict(path));
        }
        let backup = if before.is_some() {
            let mut tmp = tempfile::Builder::new()
                .prefix(".undo-")
                .rand_bytes(16)
                .tempfile_in(&self.paths.root)
                .map_err(io)?;
            copy(path, tmp.as_file_mut()).map_err(io)?;
            tmp.as_file().sync_all().map_err(io)?;
            if file_digest(tmp.path())? != before {
                return Err(conflict(path));
            }
            Some(tmp)
        } else {
            None
        };
        self.entries.push(Entry {
            path: path.to_owned(),
            before,
            after,
            backup: backup
                .as_ref()
                .map(|f| f.path().file_name().unwrap().to_string_lossy().into_owned()),
        });
        let bytes = serde_json::to_vec(&self.entries)?;
        write_file(&journal(self.paths), |out| out.write_all(&bytes))?;
        if let Some(file) = backup {
            file.keep().map_err(|e| io(e.error))?;
        }
        Ok(())
    }

    pub(super) fn bytes(
        &mut self,
        path: &Path,
        before: Option<DigestBytes>,
        bytes: &[u8],
    ) -> Result<()> {
        self.save(path, before, Some(Sha256::digest(bytes).into()))?;
        write_file(path, |out| out.write_all(bytes))
    }

    pub(super) fn binary(
        &mut self,
        path: &Path,
        before: Option<DigestBytes>,
        source: &Path,
        after: DigestBytes,
    ) -> Result<()> {
        self.save(path, before, Some(after))?;
        let dir = path.parent().ok_or_else(|| conflict(path))?;
        fs::create_dir_all(dir).map_err(io)?;
        let mut staged = tempfile::NamedTempFile::new_in(dir).map_err(io)?;
        copy(source, staged.as_file_mut()).map_err(io)?;
        staged.as_file().sync_all().map_err(io)?;
        if file_digest(staged.path())? != Some(after) || file_digest(path)? != before {
            return Err(conflict(path));
        }
        staged.persist(path).map_err(|e| io(e.error))?;
        Ok(())
    }

    pub(super) fn remove(&mut self, path: &Path, before: DigestBytes) -> Result<()> {
        self.save(path, Some(before), None)?;
        fs::remove_file(path).map_err(io)
    }

    fn finish(&self) -> Result<()> {
        if self.entries.is_empty() {
            return Ok(());
        }
        fs::remove_file(journal(self.paths)).map_err(io)?;
        for entry in &self.entries {
            if let Some(name) = &entry.backup
                && let Ok(path) = backup_path(self.paths, name)
            {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }

    fn undo(&self) -> Result<()> {
        for entry in self.entries.iter().rev() {
            let path = &entry.path;
            if !allowed(self.paths, path) {
                return Err(conflict(path));
            }
            skill_version::checked_directory(path.parent().ok_or_else(|| conflict(path))?)?;
            let now = file_digest(path)?;
            if now == entry.before {
                continue;
            }
            if now != entry.after {
                return Err(conflict(path));
            }
            match (&entry.backup, entry.before) {
                (Some(name), Some(_)) => {
                    let backup = backup_path(self.paths, name)?;
                    if file_digest(&backup)? != entry.before {
                        return Err(conflict(&backup));
                    }
                    write_file(path, |out| copy(&backup, out))?;
                }
                (None, None) => fs::remove_file(path).map_err(io)?,
                _ => return Err(conflict(path)),
            }
        }
        self.finish()
    }
}

pub(super) fn recover(paths: &Paths) -> Result<()> {
    let file = journal(paths);
    match fs::symlink_metadata(&file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Ok(meta) if meta.is_file() && meta.len() < 512 * 1024 => {}
        _ => return Err(conflict(&file)),
    }
    let entries: Vec<Entry> =
        serde_json::from_slice(&fs::read(&file).map_err(io)?).map_err(|_| conflict(&file))?;
    if entries.is_empty() {
        return Err(conflict(&file));
    }
    Transaction { paths, entries }.undo().map_err(|e| {
        Error::new(
            "AGENT_RECOVERY_PENDING",
            format!("未能完成回滚，已保留备份。{}", e.message),
        )
    })
}

pub(super) fn run<T>(
    paths: &Paths,
    apply: impl FnOnce(&mut Transaction) -> Result<T>,
) -> Result<T> {
    let mut tx = Transaction {
        paths,
        entries: vec![],
    };
    match apply(&mut tx).and_then(|value| tx.finish().map(|_| value)) {
        Ok(value) => Ok(value),
        Err(e) => {
            if !tx.entries.is_empty() {
                recover(paths)?;
                return Err(Error::new(
                    e.code,
                    format!("{} 已回滚本次集成更改。", e.message),
                ));
            }
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, Paths) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let paths = Paths {
            skill: root.join("skill"),
            root,
        };
        fs::write(paths.cli(), b"old").unwrap();
        (dir, paths)
    }

    #[test]
    fn failure_restores_replaced_removed_and_new_files() {
        let (_dir, p) = setup();
        let entry = p.skill.join("SKILL.md");
        fs::write(p.manifest(), b"record").unwrap();
        let result: Result<()> = run(&p, |tx| {
            tx.bytes(&p.cli(), file_digest(&p.cli())?, b"new")?;
            tx.bytes(&entry, None, b"new skill")?;
            tx.remove(&p.manifest(), file_digest(&p.manifest())?.unwrap())?;
            Err(Error::new("AGENT_VERIFY_FAILED", "failed"))
        });
        assert_eq!(result.unwrap_err().code, "AGENT_VERIFY_FAILED");
        assert_eq!(fs::read(p.cli()).unwrap(), b"old");
        assert_eq!(fs::read(p.manifest()).unwrap(), b"record");
        assert!(!entry.exists() && !journal(&p).exists());
    }

    #[test]
    fn source_change_does_not_replace_original_or_block_rollback() {
        let (_dir, p) = setup();
        let source = p.root.join("source");
        fs::write(&source, b"replacement").unwrap();
        let result = run(&p, |tx| {
            tx.binary(&p.cli(), file_digest(&p.cli())?, &source, [0; 32])
        });
        assert!(result.is_err());
        assert_eq!(fs::read(p.cli()).unwrap(), b"old");
        assert!(!journal(&p).exists());
    }

    #[test]
    fn crash_recovery_preserves_a_concurrent_edit_and_retries() {
        let (_dir, p) = setup();
        let mut tx = Transaction {
            paths: &p,
            entries: vec![],
        };
        tx.bytes(&p.cli(), file_digest(&p.cli()).unwrap(), b"new")
            .unwrap();
        drop(tx);
        fs::write(p.cli(), b"local").unwrap();
        assert!(recover(&p).is_err());
        assert_eq!(fs::read(p.cli()).unwrap(), b"local");
        assert!(journal(&p).exists());
        fs::write(p.cli(), b"new").unwrap();
        recover(&p).unwrap();
        recover(&p).unwrap();
        assert_eq!(fs::read(p.cli()).unwrap(), b"old");
    }

    #[test]
    fn never_undo_a_path_outside_the_managed_set() {
        let (_dir, p) = setup();
        let user = p.root.join("notes");
        fs::write(&user, b"private").unwrap();
        let entry = Entry {
            path: user.clone(),
            backup: None,
            before: None,
            after: file_digest(&user).unwrap(),
        };
        fs::write(journal(&p), serde_json::to_vec(&[entry]).unwrap()).unwrap();
        assert!(recover(&p).is_err());
        assert_eq!(fs::read(user).unwrap(), b"private");
    }
}

#[cfg(test)]
#[test]
fn invalid_executable_rolls_back_the_whole_install() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().canonicalize().unwrap();
    let paths = Paths {
        root: home.join("agent"),
        skill: home.join("skills/podcast-edit"),
    };
    let _lock = paths.install_lock().unwrap();
    let source = home.join(CLI);
    fs::write(&source, b"invalid executable").unwrap();
    let media = home.join("PodcastMedia");
    fs::create_dir_all(&media).unwrap();
    for name in crate::media::ffmpeg::TOOL_NAMES {
        fs::write(media.join(name), b"media").unwrap();
    }
    assert!(install_locked(&paths, source, None).is_err());
    assert!(!paths.cli().exists());
    assert!(!paths.manifest().exists());
    assert!(!paths.skill.join("SKILL.md").exists());
    assert!(!journal(&paths).exists());
    for name in crate::media::ffmpeg::TOOL_NAMES {
        assert!(!paths.root.join("PodcastMedia").join(name).exists());
    }
}
