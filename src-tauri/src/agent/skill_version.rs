//! Read-only version inspection and explicit, backed up restoration of managed Skill files.
use super::*;
use semver::Version;

const ENTRY: &str = "SKILL.md";
const LIMIT: u64 = 512 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SkillState {
    Missing,
    Current,
    Update,
    Unrecorded,
    Modified,
    Newer,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillVersion {
    channel: &'static str,
    pub(super) state: SkillState,
    installed_version: Option<String>,
    bundled_version: String,
    can_open: bool,
    can_migrate: bool,
    pub(super) ticket: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) upgrade_note: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredSkill {
    status: SkillVersion,
    backup_path: PathBuf,
}

type Files = BTreeMap<&'static str, Option<Vec<u8>>>;

fn version(bytes: &[u8]) -> Option<Version> {
    let mut lines = std::str::from_utf8(bytes).ok()?.lines();
    if lines.next()? != "---" {
        return None;
    }
    let mut metadata = false;
    for line in lines.take_while(|line| *line != "---") {
        if !line.starts_with(' ') && !line.trim().is_empty() {
            metadata = line.trim_end() == "metadata:";
        } else if metadata && let Some(value) = line.strip_prefix("  version:") {
            return Version::parse(value.trim().trim_matches(['"', '\''])).ok();
        }
    }
    None
}

pub(super) fn bundled_version() -> Version {
    version(SKILL_SOURCE.as_bytes()).expect("bundled Skill declares metadata.version")
}

pub(super) fn checked_directory(path: &Path) -> Result<()> {
    for existing in path.ancestors() {
        match fs::symlink_metadata(existing) {
            Ok(meta) => {
                if !meta.is_dir() || existing.canonicalize().map_err(io)? != existing {
                    return Err(conflict(existing));
                }
                return Ok(());
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(io(e)),
        }
    }
    Err(conflict(path))
}

fn read_file(path: &Path) -> Result<Option<Vec<u8>>> {
    checked_directory(path.parent().ok_or_else(|| conflict(path))?)?;
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && meta.len() <= LIMIT => {}
        Ok(_) => return Err(conflict(path)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io(e)),
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path).map_err(io)?;
    if !file.metadata().map_err(io)?.is_file() {
        return Err(conflict(path));
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).map_err(io)?;
    if bytes.len() as u64 > LIMIT {
        return Err(conflict(path));
    }
    Ok(Some(bytes))
}

fn digest(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

fn checksums() -> BTreeMap<String, [u8; 32]> {
    SKILL
        .iter()
        .map(|(name, body)| ((*name).to_owned(), digest(body.as_bytes())))
        .collect()
}

struct Snapshot {
    status: SkillVersion,
    files: Files,
    record: Option<Installation>,
}

fn inspect(paths: &Paths) -> Result<Snapshot> {
    let bundled = bundled_version();
    let manifest = read_file(&paths.manifest())?;
    let record: Option<Installation> = manifest
        .as_deref()
        .and_then(|b| serde_json::from_slice(b).ok());
    let known = record
        .as_ref()
        .and_then(|r| r.skill_version.as_deref())
        .and_then(|v| Version::parse(v).ok());
    let files: Files = SKILL
        .iter()
        .map(|(name, _)| *name)
        .chain(
            RETIRED_SKILL_REFERENCES
                .iter()
                .copied()
                .filter(|name| record.as_ref().is_some_and(|r| r.skill.contains_key(*name))),
        )
        .map(|name| read_file(&paths.skill.join(name)).map(|file| (name, file)))
        .collect::<Result<_>>()?;
    let entry = files.get(ENTRY).and_then(Option::as_deref);
    let declared = entry.and_then(version);
    let actual: BTreeMap<String, [u8; 32]> = files
        .iter()
        .filter_map(|(name, value)| {
            value
                .as_deref()
                .map(|bytes| ((*name).to_owned(), digest(bytes)))
        })
        .collect();
    let recorded = record.as_ref().map(|r| &r.skill);
    let observed_newer = known
        .iter()
        .chain(declared.iter())
        .filter(|v| *v > &bundled)
        .max();
    let state = if observed_newer.is_some() {
        SkillState::Newer
    } else if actual.is_empty() {
        SkillState::Missing
    } else if known.is_none() {
        SkillState::Unrecorded
    } else if recorded.is_some_and(|files| {
        actual.len() < files.len()
            && actual
                .iter()
                .all(|(key, value)| files.get(key) == Some(value))
    }) {
        SkillState::Update
    } else if recorded != Some(&actual) {
        SkillState::Modified
    } else if actual == checksums() && known.as_ref() == Some(&bundled) {
        SkillState::Current
    } else {
        SkillState::Update
    };
    let can_migrate = state == SkillState::Unrecorded
        && entry.is_some()
        && record
            .as_ref()
            .is_some_and(|r| r.skill_version.is_none() && r.skill == actual);
    let ticket = hex(&digest(&serde_json::to_vec(&(
        channel(),
        bundled.to_string(),
        manifest.as_deref().map(digest),
        actual,
    ))?));
    Ok(Snapshot {
        status: SkillVersion {
            channel: channel(),
            upgrade_note: None,
            state,
            installed_version: observed_newer.or(known.as_ref()).map(ToString::to_string),
            bundled_version: bundled.to_string(),
            can_migrate,
            can_open: can_open_directory(paths)?,
            ticket,
        },
        files,
        record,
    })
}

fn changed() -> Error {
    Error::new(
        "AGENT_SKILL_CHANGED",
        "本机 Skill 状态已变化，请重新检查后再操作。",
    )
}

pub fn skill_status() -> Result<SkillVersion> {
    let paths = Paths::user()?;
    status_for(&paths).map(|(skill, _)| skill)
}

pub(super) fn status_for(paths: &Paths) -> Result<(SkillVersion, Option<Installation>)> {
    match inspect(paths) {
        Ok(snapshot) => Ok((snapshot.status, snapshot.record)),
        Err(error)
            if error.code == "AGENT_INSTALL_CONFLICT"
                && can_open_directory(paths).unwrap_or(false) =>
        {
            // An unsafe podcast-edit leaf does not prevent opening its safe parent.
            Ok((
                SkillVersion {
                    channel: channel(),
                    upgrade_note: None,
                    state: SkillState::Unrecorded,
                    installed_version: None,
                    bundled_version: bundled_version().to_string(),
                    can_open: true,
                    can_migrate: false,
                    ticket: String::new(),
                },
                None,
            ))
        }
        Err(error) => Err(error),
    }
}

pub(super) fn confirm_install(paths: &Paths, expected: Option<&str>) -> Result<()> {
    let snapshot = inspect(paths)?;
    if snapshot.status.state == SkillState::Newer
        || expected.is_some_and(|ticket| {
            snapshot.status.ticket != ticket
                || !snapshot.status.can_migrate
                    && !matches!(
                        snapshot.status.state,
                        SkillState::Missing | SkillState::Update | SkillState::Current
                    )
        })
    {
        return Err(changed());
    }
    Ok(())
}

fn directory(paths: &Paths) -> Result<&Path> {
    let dir = paths.skill.parent().ok_or_else(|| conflict(&paths.skill))?;
    checked_directory(dir)?;
    Ok(dir)
}

fn can_open_directory(paths: &Paths) -> Result<bool> {
    directory(paths)?.try_exists().map_err(io)
}

fn open_target(paths: &Paths) -> Result<&Path> {
    let dir = directory(paths)?;
    if !dir.try_exists().map_err(io)? {
        return Err(Error::new(
            "AGENT_SKILL_MISSING",
            "Skill 安装目录还不存在。",
        ));
    }
    Ok(dir)
}

pub fn open_skill() -> Result<()> {
    let paths = Paths::user()?;
    let dir = open_target(&paths)?;
    #[cfg(target_os = "macos")]
    const OPEN: &str = "/usr/bin/open";
    #[cfg(target_os = "windows")]
    const OPEN: &str = "explorer.exe";
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    const OPEN: &str = "xdg-open";
    Command::new(OPEN)
        .arg(dir)
        .spawn()
        .map_err(|_| Error::new("AGENT_SKILL_OPEN", "无法用系统打开 Skill 安装目录。"))?;
    Ok(())
}

fn save_backup(paths: &Paths, files: &Files) -> Result<PathBuf> {
    let root = paths.root.join("skill-backups");
    checked_directory(&root)?;
    fs::create_dir_all(&root).map_err(io)?;
    let backup = tempfile::Builder::new()
        .prefix("podcast-edit-")
        .tempdir_in(root)
        .map_err(io)?;
    for (name, bytes) in files {
        if let Some(bytes) = bytes {
            write_file(&backup.path().join(name), |file| file.write_all(bytes))?;
        }
    }
    Ok(backup.keep())
}

pub fn restore_skill(expected: &str) -> Result<RestoredSkill> {
    restore(&Paths::user()?, expected)
}

fn restore(paths: &Paths, expected: &str) -> Result<RestoredSkill> {
    let _lock = paths.install_lock()?;
    transaction::recover(paths)?;
    let manifest_before = file_digest(&paths.manifest())?;
    let before = inspect(paths)?;
    if before.status.state != SkillState::Modified || before.status.ticket != expected {
        return Err(changed());
    }
    let mut record = before.record.ok_or_else(changed)?;
    let backup_path = save_backup(paths, &before.files)?;
    if inspect(paths)?.status.ticket != expected {
        return Err(changed());
    }
    let apply = |tx: &mut transaction::Transaction| -> Result<()> {
        for &(name, content) in SKILL {
            let path = paths.skill.join(name);
            let old = read_file(&path)?;
            if old != before.files[name] {
                return Err(changed());
            }
            if old.as_deref() != Some(content.as_bytes()) {
                tx.bytes(&path, old.as_deref().map(digest), content.as_bytes())?;
            }
        }
        // Leave unknown and historical files alone; record only the built-in bundle.
        record.skill = checksums();
        record.skill_version = Some(bundled_version().to_string());
        let next_record = serde_json::to_vec(&record)?;
        tx.bytes(&paths.manifest(), manifest_before, &next_record)?;
        Ok(())
    };
    transaction::run(paths, apply).map_err(|error| {
        Error::new(
            error.code,
            format!("{} 备份：{}", error.message, backup_path.display()),
        )
    })?;
    Ok(RestoredSkill {
        status: inspect(paths)?.status,
        backup_path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_target_is_the_shared_directory_even_without_hatecut_skill() {
        let home = tempfile::tempdir().unwrap();
        let root = home.path().canonicalize().unwrap();
        let dir = root.join("skills");
        let paths = Paths {
            root: root.join("agent"),
            skill: dir.join("podcast-edit"),
        };
        assert_eq!(open_target(&paths).unwrap_err().code, "AGENT_SKILL_MISSING");
        assert!(!dir.exists());
        fs::create_dir_all(dir.join("synthetic-other-skill")).unwrap();
        assert_eq!(open_target(&paths).unwrap(), dir);
        assert!(!paths.skill.exists());
    }
}
