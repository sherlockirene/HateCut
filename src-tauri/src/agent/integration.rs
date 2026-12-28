//! Inspect the installed copy against its originating application, never execute
//! a program just because an installation record points to it.
use super::*;
use crate::components::worker_bundle;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CliStatus {
    state: &'static str,
    bundled_version: Option<&'static str>,
    installed_version: Option<String>,
}

fn media_state(record: &Installation, root: &Path, source: Option<&Path>) -> &'static str {
    let target = root.join("PodcastMedia");
    let original = source.map(|path| path.with_file_name("PodcastMedia"));
    if record.media.is_empty() && !original.as_ref().is_some_and(|dir| dir.is_dir()) {
        return "external";
    }
    for name in crate::media::ffmpeg::TOOL_NAMES {
        let Some(expected) = record.media.get(name) else {
            return "missing";
        };
        let Ok(Some(actual)) = file_digest(&target.join(name)) else {
            return "missing";
        };
        if &actual != expected {
            return "modified";
        }
        if original
            .as_ref()
            .is_some_and(|dir| file_digest(&dir.join(name)).ok().flatten() != Some(actual))
        {
            return "outdated";
        }
    }
    "current"
}

fn speech_state(record: &Installation, cli: &Path) -> &'static str {
    #[cfg(windows)]
    if let Some(bundle) = &record.windows_bundle {
        return if bundle.matches(&record.cli) {
            "current"
        } else {
            "mismatch"
        };
    }
    if !worker_bundle::ENABLED {
        return "external";
    }
    let matches = |file: Result<Option<PathBuf>>, expected: Option<[u8; 32]>| match file {
        Ok(Some(path)) => expected.is_some() && file_digest(&path).ok().flatten() == expected,
        Ok(None) => expected.is_none(),
        Err(_) => false,
    };
    if matches(worker_bundle::packaged_for(cli), record.speech_worker)
        && matches(
            worker_bundle::coreml_packaged_for(cli),
            record.coreml_worker,
        )
    {
        "current"
    } else {
        "mismatch"
    }
}

impl Paths {
    pub(super) fn status(&self) -> Result<Status> {
        let skill = skill_version::status_for(self)?;
        let cli = self.cli();
        let bundled = bundled_cli()?.canonicalize().ok();
        let standalone = bundled.as_ref() == Some(&cli);
        let saved = fs::read(self.manifest())
            .ok()
            .and_then(|raw| serde_json::from_slice::<Installation>(&raw).ok());
        let source = if standalone {
            saved
                .as_ref()
                .and_then(|record| record.source.clone())
                .filter(|p| {
                    p.is_absolute()
                        && p.file_name() == cli.file_name()
                        && p.canonicalize().is_ok_and(|real| real == *p && real != cli)
                })
        } else {
            bundled
        };
        let build_id = source
            .as_deref()
            .and_then(|p| file_digest(p).ok().flatten());
        let installed = file_digest(&cli).ok().flatten();
        let trusted = saved.as_ref().is_some_and(|r| {
            Some(r.cli) == installed && r.channel.as_deref().is_none_or(|c| c == channel())
        });
        let state = if installed.is_none() {
            "missing"
        } else if !trusted {
            "modified"
        } else if build_id.is_none() {
            "unverified"
        } else if build_id != installed {
            "outdated"
        } else {
            "current"
        };
        let media = saved.as_ref().map_or("unverified", |r| {
            media_state(r, &self.root, source.as_deref())
        });
        let speech_worker = saved
            .as_ref()
            .map_or("unverified", |r| speech_state(r, &cli));
        let mut digest = Sha256::new();
        for (name, body) in SKILL {
            digest.update(name.as_bytes());
            digest.update(body.as_bytes());
        }
        let skill_matches = skill.state == skill_version::SkillState::Current;
        let compatible = state == "current"
            && skill_matches
            && matches!(media, "current" | "external")
            && matches!(speech_worker, "current" | "external");
        let version = env!("CARGO_PKG_VERSION");
        let installed_version = if !trusted {
            None
        } else if standalone || state == "current" {
            Some(version.to_owned())
        } else {
            saved.and_then(|r| r.version)
        };
        Ok(Status {
            connected: compatible,
            compatible,
            channel: channel(),
            skill,
            cli: CliStatus {
                state,
                installed_version,
                bundled_version: (!standalone || state == "current").then_some(version),
            },
            media,
            speech_worker,
            needs_sync: !compatible && self.manifest().is_file(),
            build_id: build_id.map(|v| hex(&v)),
            installed_build_id: installed.map(|v| hex(&v)),
            skill_matches,
            skill_digest: hex(&digest.finalize()),
            cli_path: cli,
            skill_path: self.skill.clone(),
        })
    }
}
