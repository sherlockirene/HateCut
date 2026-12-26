//! User-scoped installation and project handoff for local editing agents.
use crate::live::{Error, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Command,
};

pub mod activity;
pub mod commentary;
mod current;
pub(crate) mod desktop_delivery;
pub mod reading;
pub mod work;
pub use desktop_delivery::report_deleted;
pub(crate) mod foreground;
mod skill_version;
pub(crate) mod speech_handoff;
#[cfg(any(windows, test))]
pub(crate) mod windows_bundle;
pub use skill_version::{RestoredSkill, SkillVersion, open_skill, restore_skill, skill_status};
pub use speech_handoff::{from_audio as prepare_recording, handoff as request_speech_handoff};
pub mod debug;
#[cfg(all(target_os = "macos", debug_assertions))]
pub mod demo;
pub(crate) use current::Windows;
pub use current::{current, identity};
const SKILL_SOURCE: &str = include_str!("../../skills/podcast-edit/SKILL.md");
const SKILL: &[(&str, &str)] = &[
    (
        "references/workflow.md",
        include_str!("../../skills/podcast-edit/references/workflow.md"),
    ),
    ("SKILL.md", SKILL_SOURCE),
    (
        "references/commands.md",
        include_str!("../../skills/podcast-edit/references/commands.md"),
    ),
    (
        "references/dialogue.md",
        include_str!("../../skills/podcast-edit/references/dialogue.md"),
    ),
    (
        "references/montage.md",
        include_str!("../../skills/podcast-edit/references/montage.md"),
    ),
];
const RETIRED_SKILL_REFERENCES: &[&str] = &[
    "references/editorial.md",
    "references/episode.md",
    "references/organization.md",
    "references/reading.md",
    "references/verification.md",
];
const CLI: &str = if cfg!(windows) {
    "podcastctl.exe"
} else {
    "podcastctl"
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub connected: bool,
    compatible: bool,
    build_id: Option<String>,
    installed_build_id: Option<String>,
    skill_digest: String,
    skill_matches: bool,
    cli_path: PathBuf,
    skill_path: PathBuf,
}

#[derive(Default, Deserialize, Serialize)]
struct Installation {
    #[cfg(windows)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    windows_bundle: Option<windows_bundle::Bundle>,
    cli: [u8; 32],
    #[serde(default)]
    media: BTreeMap<String, [u8; 32]>,
    skill: BTreeMap<String, [u8; 32]>,
    #[serde(
        default,
        rename = "skillVersion",
        skip_serializing_if = "Option::is_none"
    )]
    skill_version: Option<String>,
    #[serde(default)]
    speech_worker: Option<[u8; 32]>,
    #[serde(default)]
    coreml_worker: Option<[u8; 32]>,
}

struct Paths {
    root: PathBuf,
    skill: PathBuf,
}

impl Paths {
    fn user() -> Result<Self> {
        if crate::distribution::REFERENCE {
            return Err(Error::new(
                "AGENT_REFERENCE_ISOLATED",
                "参考预览不改动本机已安装的 Codex 技能。",
            ));
        }
        let home = std::env::home_dir()
            .ok_or_else(|| Error::new("AGENT_HOME_UNAVAILABLE", "无法定位当前用户目录。"))?;
        let home = home.canonicalize().map_err(io)?;
        Ok(Self {
            root: home.join(".local/share/podcast-desktop/agent"),
            skill: home.join(".agents/skills/podcast-edit"),
        })
    }

    fn cli(&self) -> PathBuf {
        self.root.join(CLI)
    }
    fn manifest(&self) -> PathBuf {
        self.root.join("installation.json")
    }

    fn install_lock(&self) -> Result<File> {
        skill_version::checked_directory(&self.root)?;
        fs::create_dir_all(&self.root).map_err(io)?;
        let path = self.root.join("install.lock");
        managed_lock(&path)
    }

    fn status(&self) -> Status {
        let hash = |path: &Path| file_digest(path).ok().flatten().map(|d| hex(&d));
        let build_id = bundled_cli().ok().and_then(|p| hash(&p));
        let installed_build_id = if bundled_cli().ok().as_ref() == Some(&self.cli()) {
            build_id.clone()
        } else {
            hash(&self.cli())
        };
        let mut digest = Sha256::new();
        let mut skill_matches = true;
        for (name, source) in SKILL {
            digest.update(name.as_bytes());
            digest.update(source.as_bytes());
            skill_matches &=
                fs::read(self.skill.join(name)).is_ok_and(|bytes| bytes == source.as_bytes());
        }
        let recorded = fs::read(self.manifest())
            .ok()
            .and_then(|raw| serde_json::from_slice::<Installation>(&raw).ok());
        let worker_matches = if crate::components::worker_bundle::ENABLED {
            use crate::components::worker_bundle;
            worker_bundle::packaged_for(&self.cli())
                .ok()
                .flatten()
                .and_then(|path| file_digest(&path).ok().flatten())
                .is_some_and(|got| {
                    recorded.as_ref().and_then(|record| record.speech_worker) == Some(got)
                })
        } else {
            true
        };
        let coreml_matches =
            match crate::components::worker_bundle::coreml_packaged_for(&self.cli()) {
                Ok(Some(path)) => file_digest(&path).ok().flatten().is_some_and(|key| {
                    recorded.as_ref().and_then(|record| record.coreml_worker) == Some(key)
                }),
                Ok(None) => true,
                Err(_) => false,
            };
        #[cfg(windows)]
        let worker_matches = worker_matches
            && recorded.as_ref().is_some_and(|record| {
                record
                    .windows_bundle
                    .as_ref()
                    .is_none_or(|bundle| bundle.matches(&record.cli))
                    && crate::media::ffmpeg::TOOL_NAMES.iter().all(|name| {
                        record.media.get(*name).is_some_and(|expected| {
                            file_digest(&self.root.join("PodcastMedia").join(name))
                                .ok()
                                .flatten()
                                .as_ref()
                                == Some(expected)
                        }) || (record.media.is_empty() && record.windows_bundle.is_none())
                    })
            });
        let compatible = build_id.is_some()
            && build_id == installed_build_id
            && skill_matches
            && worker_matches
            && coreml_matches
            && recorded.is_some_and(|record| Some(hex(&record.cli)) == installed_build_id);
        Status {
            connected: self.manifest().is_file() && compatible,
            compatible,
            build_id,
            installed_build_id,
            skill_matches,
            skill_digest: hex(&digest.finalize()),
            cli_path: self.cli(),
            skill_path: self.skill.clone(),
        }
    }
}

fn io(error: std::io::Error) -> Error {
    Error::new("AGENT_INSTALL_IO", error.to_string())
}

fn conflict(path: &Path) -> Error {
    Error::new(
        "AGENT_INSTALL_CONFLICT",
        format!(
            "已保留自行安装或修改的文件 {}。请移开该文件后再连接。",
            path.display()
        ),
    )
}

fn file_digest(path: &Path) -> Result<Option<[u8; 32]>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.is_file() => return Err(conflict(path)),
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io(error)),
    }
    let mut file = File::open(path).map_err(io)?;
    let mut buffer = [0; 64 * 1024];
    let mut digest = Sha256::new();
    loop {
        let count = file.read(&mut buffer).map_err(io)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(Some(digest.finalize().into()))
}

fn managed_lock(path: &Path) -> Result<File> {
    if fs::symlink_metadata(path).is_ok_and(|meta| !meta.is_file()) {
        return Err(conflict(path));
    }
    let mut options = OpenOptions::new();
    options.create(true).truncate(false).write(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let lock = options.open(path).map_err(io)?;
    lock.lock().map_err(io)?;
    Ok(lock)
}

fn write_file(path: &Path, write: impl FnOnce(&mut File) -> std::io::Result<()>) -> Result<()> {
    let dir = path.parent().expect("managed file path has a parent");
    fs::create_dir_all(dir).map_err(io)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(io)?;
    write(temp.as_file_mut()).map_err(io)?;
    temp.as_file().sync_all().map_err(io)?;
    temp.persist(path).map_err(|error| io(error.error))?;
    Ok(())
}

pub fn bundled_cli() -> Result<PathBuf> {
    Ok(std::env::current_exe().map_err(io)?.with_file_name(CLI))
}

pub fn status() -> Result<Status> {
    Ok(Paths::user()?.status())
}

fn sync_worker(
    source: &Path,
    target: &Path,
    previously_owned: Option<[u8; 32]>,
) -> Result<[u8; 32]> {
    let version = target.parent().expect("versioned worker path");
    let root = version.parent().expect("installed worker root");
    for dir in [root, version] {
        if fs::symlink_metadata(dir).is_ok_and(|item| !item.is_dir()) {
            return Err(conflict(dir));
        }
    }
    let digest = file_digest(source)?.ok_or_else(|| conflict(source))?;
    let existing = file_digest(target)?;
    if existing.is_some_and(|got| got != digest && Some(got) != previously_owned) {
        return Err(conflict(target));
    }
    if existing != Some(digest) {
        write_file(target, |out| {
            std::io::copy(&mut File::open(source)?, out)?;
            out.set_permissions(fs::metadata(source)?.permissions())
        })?;
    }
    if file_digest(target)? != Some(digest) {
        return Err(conflict(target));
    }
    Ok(digest)
}

pub fn install(source: &Path) -> Result<Status> {
    install_checked(source, None)
}

pub fn install_checked(source: &Path, ticket: Option<&str>) -> Result<Status> {
    let paths = Paths::user()?;
    let source = source.canonicalize().map_err(|_| {
        Error::new(
            "AGENT_CLI_MISSING",
            "应用包内找不到 podcastctl。请使用带 CLI 的桌面包。",
        )
    })?;
    let _lock = paths.install_lock()?;
    skill_version::confirm_install(&paths, ticket)?;
    skill_version::checked_directory(&paths.skill)?;
    skill_version::checked_directory(&paths.skill.join("references"))?;

    let manifest = paths.manifest();
    let saved: Installation = match fs::read(&manifest) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| conflict(&manifest))?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Installation::default(),
        Err(error) => return Err(io(error)),
    };
    for directory in [&paths.skill, &paths.skill.join("references")] {
        if let Ok(meta) = fs::symlink_metadata(directory)
            && !meta.is_dir()
        {
            return Err(conflict(directory));
        }
    }
    let cli = paths.cli();
    let digest = file_digest(&source)?
        .ok_or_else(|| Error::new("AGENT_CLI_MISSING", "找不到用于安装的 CLI。"))?;
    let existing = file_digest(&cli)?;
    if existing
        .as_ref()
        .is_some_and(|current| current != &digest && current != &saved.cli)
    {
        return Err(conflict(&cli));
    }
    let mut record = Installation {
        #[cfg(windows)]
        windows_bundle: if source == cli {
            saved.windows_bundle.clone()
        } else {
            windows_bundle::Bundle::capture(&source)?
        },
        cli: digest,
        media: saved.media.clone(),
        skill: BTreeMap::new(),
        skill_version: Some(skill_version::bundled_version().to_string()),
        speech_worker: None,
        coreml_worker: None,
    };
    let mut changes = Vec::new();
    for (name, content) in SKILL {
        let path = paths.skill.join(name);
        let digest: [u8; 32] = Sha256::digest(content.as_bytes()).into();
        let actual = file_digest(&path)?;
        if actual
            .as_ref()
            .is_some_and(|old| old != &digest && saved.skill.get(*name) != Some(old))
        {
            return Err(conflict(&path));
        }
        if actual.as_ref() != Some(&digest) {
            changes.push((path, content, actual));
        }
        record.skill.insert((*name).into(), digest);
    }
    let media = source.with_file_name("PodcastMedia");
    #[cfg(windows)]
    if record.windows_bundle.is_some() && !media.is_dir() {
        return Err(Error::new("AGENT_CLI_MISSING", "应用的媒体工具不完整。"));
    }
    if media.is_dir() {
        #[cfg(windows)]
        crate::storage::check(&media)?;
        let target = paths.root.join("PodcastMedia");
        if fs::symlink_metadata(&target).is_ok_and(|meta| !meta.is_dir()) {
            return Err(conflict(&target));
        }
        let mut pending = Vec::new();
        for name in crate::media::ffmpeg::TOOL_NAMES {
            let from = media.join(name);
            let to = target.join(name);
            let digest = file_digest(&from)?
                .ok_or_else(|| Error::new("AGENT_CLI_MISSING", "应用的媒体工具不完整。"))?;
            let current = file_digest(&to)?;
            if current
                .as_ref()
                .is_some_and(|old| old != &digest && saved.media.get(name) != Some(old))
            {
                return Err(conflict(&to));
            }
            if current != Some(digest) {
                pending.push((from, to));
            }
            record.media.insert(name.into(), digest);
        }
        for (from, to) in pending {
            write_file(&to, |out| {
                std::io::copy(&mut File::open(&from)?, out)?;
                out.set_permissions(fs::metadata(&from)?.permissions())
            })?;
        }
    }
    {
        use crate::components::worker_bundle;
        if let (Some(from), Some(to)) = (
            worker_bundle::packaged_for(&source)?,
            worker_bundle::standalone_destination(&cli)?,
        ) {
            // Content-addressed worker first, atomic executable switch second.
            // A concurrent old invocation still sees its old matching worker.
            record.speech_worker = Some(sync_worker(&from, &to, saved.speech_worker)?);
        }
        if let (Some(from), Some(to)) = (
            worker_bundle::coreml_packaged_for(&source)?,
            worker_bundle::coreml_standalone_destination(&cli)?,
        ) {
            record.coreml_worker = Some(sync_worker(&from, &to, saved.coreml_worker)?);
        }
    }
    if existing.as_ref() != Some(&record.cli) {
        write_file(&cli, |dest| {
            std::io::copy(&mut File::open(&source)?, dest)?;
            dest.set_permissions(fs::metadata(&source)?.permissions())
        })?;
    }
    skill_version::confirm_install(&paths, ticket)?;
    for (path, content, prior) in changes {
        skill_version::checked_directory(path.parent().expect("skill file parent"))?;
        if file_digest(&path)? != prior {
            return Err(conflict(&path));
        }
        write_file(&path, |file| file.write_all(content.as_bytes()))?;
    }
    let version = crate::background_command(&cli)
        .arg("--version")
        .output()
        .map_err(io)?;
    if !version.status.success()
        || String::from_utf8_lossy(&version.stdout).trim()
            != concat!("podcastctl ", env!("CARGO_PKG_VERSION"))
    {
        return Err(Error::new(
            "AGENT_CLI_UNAVAILABLE",
            "无法验证已安装的 podcastctl 版本。",
        ));
    }
    for name in RETIRED_SKILL_REFERENCES {
        if let Some(installed) = saved.skill.get(*name) {
            let path = paths.skill.join(name);
            if file_digest(&path)?.as_ref() == Some(installed) {
                fs::remove_file(path).map_err(io)?;
            }
        }
    }
    let bytes = serde_json::to_vec(&record)?;
    write_file(&manifest, |file| file.write_all(&bytes))?;
    Ok(paths.status())
}

#[derive(Serialize)]
pub struct Handoff {
    pub prompt: String,
}

pub fn handoff(project: &Path) -> Result<Handoff> {
    let status = status()?;
    if !status.connected {
        return Err(Error::new(
            "AGENT_NOT_CONNECTED",
            "请先在桌面首页点击「连接 Codex」。",
        ));
    }
    let project = project.canonicalize().map_err(io)?;
    if !project.is_file() {
        return Err(Error::new(
            "PROJECT_NOT_FOUND",
            "找不到可供交接的项目文件。",
        ));
    }
    Ok(Handoff {
        prompt: format!(
            "请用 $podcast-edit 处理这个工程。\n工程路径：{}\nCLI 路径：{}",
            serde_json::to_string(&project)?,
            serde_json::to_string(&status.cli_path)?,
        ),
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|x| format!("{x:02x}")).collect()
}

fn progress_file(root: &Path, project: &str) -> PathBuf {
    root.join("progress").join(format!("{project}.json"))
}

// The JSON remains a convenient debug export. The project database owns the note.
pub(crate) fn legacy_progress(path: &Path) -> Option<Vec<u8>> {
    let id = identity(path).ok()?;
    fs::read(progress_file(&Paths::user().ok()?.root, &id)).ok()
}

fn sync_progress_export(project: &str, notes: Option<&serde_json::Value>) -> Result<()> {
    let file = progress_file(&Paths::user()?.root, project);
    if let Some(notes) = notes {
        let bytes = serde_json::to_vec(notes)?;
        write_file(&file, |out| out.write_all(&bytes))?;
    } else if let Err(error) = fs::remove_file(file)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        return Err(io(error));
    }
    Ok(())
}

pub(crate) fn refresh_progress_export(path: &Path) -> Result<()> {
    let project = identity(path)?;
    let (notes, _) = crate::live::Store::open(path)?.agent_progress(None)?;
    sync_progress_export(&project, notes.as_ref())
}

pub fn progress(path: &Path, input: Option<serde_json::Value>) -> Result<serde_json::Value> {
    let project = identity(path)?;
    let (notes, stale) = crate::live::Store::open(path)?.agent_progress(input)?;
    // A failed debug export does not invalidate a committed version or progress note.
    let _ = sync_progress_export(&project, notes.as_ref());
    Ok(serde_json::json!({"projectId":project,"stale":stale,"notes":notes}))
}

pub(crate) fn installed_skill_files(root: &Path, skill: &Path) -> Result<Vec<PathBuf>> {
    let manifest = root.join("installation.json");
    if manifest.is_symlink() || !manifest.try_exists().map_err(io)? {
        return Ok(vec![]);
    }
    let saved: Installation = serde_json::from_slice(&fs::read(manifest).map_err(io)?)?;
    let mut files = vec![];
    for &(name, _) in SKILL {
        let path = skill.join(name);
        if !path.is_symlink()
            && saved.skill.contains_key(name)
            && file_digest(&path)?.as_ref() == saved.skill.get(name)
        {
            files.push(path);
        }
    }
    Ok(files)
}

#[cfg(test)]
mod speech_worker_install_tests {
    use super::*;

    #[test]
    fn standalone_refresh_keeps_old_worker_and_rejects_unowned_content() {
        let root = tempfile::tempdir().unwrap();
        let src_a = root.path().join("app-a");
        let src_b = root.path().join("app-b");
        fs::write(&src_a, b"built A").unwrap();
        fs::write(&src_b, b"built B").unwrap();
        let worker = root.path().join("integration/PodcastSpeech");
        let a = worker.join("worker-a/podcast-speech");
        let b = worker.join("worker-b/podcast-speech");
        let owned_a = sync_worker(&src_a, &a, None).unwrap();
        let owned_b = sync_worker(&src_b, &b, Some(owned_a)).unwrap();
        assert_ne!(owned_a, owned_b);
        assert_eq!(fs::read(&a).unwrap(), b"built A");
        assert_eq!(fs::read(&b).unwrap(), b"built B");
        fs::write(&b, b"unexpected standalone edit").unwrap();
        assert_eq!(
            sync_worker(&src_b, &b, Some(owned_b)).unwrap_err().code,
            "AGENT_INSTALL_CONFLICT"
        );
        assert_eq!(fs::read(&b).unwrap(), b"unexpected standalone edit");
    }
}

#[cfg(test)]
#[test]
fn windows_connection_rejects_missing_or_replaced_dependencies() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let cli = root.join("podcastctl.exe");
    fs::create_dir(root.join("PodcastSpeech")).unwrap();
    fs::write(&cli, b"cli").unwrap();
    fs::write(root.join("podcast-desktop.exe"), b"app").unwrap();
    assert!(windows_bundle::Bundle::capture(&cli).is_err());
    for name in windows_bundle::RUNTIME {
        fs::write(root.join("PodcastSpeech").join(name), b"runtime").unwrap();
    }
    let bundle = windows_bundle::Bundle::capture(&cli).unwrap().unwrap();
    let digest = file_digest(&cli).unwrap().unwrap();
    assert!(bundle.matches(&digest));
    assert!(!bundle.matches(&[0; 32]));
    let gpu = root.join("PodcastSpeech/directml");
    fs::create_dir(&gpu).unwrap();
    fs::write(gpu.join("DirectML.dll"), b"gpu").unwrap();
    assert!(!bundle.matches(&digest));
    fs::remove_dir_all(gpu).unwrap();
    assert!(bundle.matches(&digest));
    let dll = root.join("PodcastSpeech/onnxruntime.dll");
    fs::write(&dll, b"replaced").unwrap();
    assert!(!bundle.matches(&digest));
    fs::remove_file(dll).unwrap();
    assert!(!bundle.matches(&digest));
}
