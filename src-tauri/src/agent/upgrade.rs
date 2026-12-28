//! Only the app that installed a managed release can advance it automatically.
use super::*;
use semver::Version;
use skill_version::SkillState;

fn eligible(record: &Installation, source: &Path, current: &Version) -> bool {
    record.channel.as_deref() == Some("release")
        && record.source.as_deref() == Some(source)
        && record
            .version
            .as_deref()
            .and_then(|v| Version::parse(v).ok())
            .is_some_and(|v| v < *current)
}

pub fn sync_upgrade() -> Result<SkillVersion> {
    let paths = Paths::user()?;
    skill_version::checked_directory(&paths.root)?;
    let pending = paths
        .root
        .join("pending-install.json")
        .try_exists()
        .map_err(io)?;
    let release = !DEVELOPMENT && !crate::github::UPDATE_REPO.is_empty();
    if !pending && (!release || !paths.manifest().try_exists().map_err(io)?) {
        return skill_status();
    }
    let _lock = paths.install_lock()?;
    transaction::recover(&paths)?;
    let (mut skill, record) = skill_version::status_for(&paths)?;
    if pending {
        skill.upgrade_note = Some("已恢复中断前的集成文件，请检查组件后重试。".into());
        return Ok(skill);
    }
    let Some(record) = record else {
        return Ok(skill);
    };
    let Some(source) = bundled_cli()?.canonicalize().ok() else {
        return Ok(skill);
    };
    if release
        && source != paths.cli()
        && (record.channel.is_none()
            || record.version.is_none()
            || record.source.as_ref() != Some(&source))
    {
        skill.upgrade_note = Some("无法核实旧安装来源，请检查后手动同步。".into());
        return Ok(skill);
    }
    if !release
        || source == paths.cli()
        || !eligible(
            &record,
            &source,
            &Version::parse(env!("CARGO_PKG_VERSION")).unwrap(),
        )
    {
        return Ok(skill);
    }
    // A missing file may represent an intentional uninstall. Repair only on request.
    if !matches!(skill.state, SkillState::Current | SkillState::Update)
        || record.skill.keys().any(|name| {
            !SKILL.iter().any(|(key, _)| key == name)
                && !RETIRED_SKILL_REFERENCES.contains(&name.as_str())
                || !paths.skill.join(name).is_file()
        })
        || file_digest(&paths.cli())? != Some(record.cli)
        || record.media.iter().any(|(name, expected)| {
            !crate::media::ffmpeg::TOOL_NAMES.contains(&name.as_str())
                || file_digest(&paths.root.join("PodcastMedia").join(name))
                    .ok()
                    .flatten()
                    != Some(*expected)
        })
    {
        skill.upgrade_note = Some("安装文件有变化，已跳过自动同步。".into());
        return Ok(skill);
    }
    match install_locked(&paths, source, Some(&skill.ticket)) {
        Ok(mut result) => {
            result.skill.upgrade_note = Some("已同步本版 Codex 集成。".into());
            Ok(result.skill)
        }
        Err(error) => {
            skill.upgrade_note = Some(format!("同步失败。{}", error.message));
            Ok(skill)
        }
    }
}

#[test]
fn only_newer_release_at_the_original_location_is_eligible() {
    let source = Path::new("installed/podcastctl");
    let mut record = Installation {
        source: Some(source.into()),
        channel: Some("release".into()),
        version: Some("1.0.0".into()),
        ..Default::default()
    };
    let next = Version::new(1, 1, 0);
    assert!(eligible(&record, source, &next));
    assert!(!eligible(&record, source, &Version::new(1, 0, 0)));
    assert!(!eligible(&record, source, &Version::new(0, 9, 0)));
    assert!(!eligible(&record, Path::new("other/podcastctl"), &next));
    record.channel = Some("development".into());
    assert!(!eligible(&record, source, &next));
    record.channel = None;
    assert!(!eligible(&record, source, &next));
}
