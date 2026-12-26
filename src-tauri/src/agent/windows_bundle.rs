//! Bind the per-user CLI to one installed application, never a PATH lookup.
use super::*;

const DESKTOP: &str = "podcast-desktop.exe";
pub(super) const RUNTIME: [&str; 4] = [
    "podcast-speech.exe",
    "onnxruntime.dll",
    "onnxruntime_providers_shared.dll",
    "sherpa-onnx-c-api.dll",
];

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(super) struct Bundle {
    root: PathBuf,
    desktop: [u8; 32],
    speech: BTreeMap<String, [u8; 32]>,
}

fn missing() -> Error {
    Error::new(
        "AGENT_CLI_MISSING",
        "安装包缺少桌面或语音组件，请修复安装后重新连接 Codex。",
    )
}

impl Bundle {
    pub(super) fn capture(cli: &Path) -> Result<Option<Self>> {
        let root = cli.parent().ok_or_else(missing)?;
        let speech = root.join("PodcastSpeech");
        let desktop = root.join(DESKTOP);
        // Allow a bare development CLI without a desktop installation.
        if !speech.try_exists().map_err(io)? && !desktop.try_exists().map_err(io)? {
            return Ok(None);
        }
        if !root.is_absolute() || root.canonicalize().map_err(io)? != root {
            return Err(conflict(root));
        }
        crate::storage::check(&speech)?;
        let desktop = file_digest(&desktop)?.ok_or_else(missing)?;
        let mut files = BTreeMap::new();
        for name in RUNTIME {
            files.insert(
                name.to_owned(),
                file_digest(&speech.join(name))?.ok_or_else(missing)?,
            );
        }
        let gpu = speech.join("directml");
        if gpu.try_exists().map_err(io)? {
            crate::storage::check(&gpu)?;
            for name in [
                "podcast-speech.exe",
                "onnxruntime.dll",
                "sherpa-onnx-c-api.dll",
                "DirectML.dll",
            ] {
                if let Some(hash) = file_digest(&gpu.join(name))? {
                    files.insert(format!("directml/{name}"), hash);
                }
            }
        }
        Ok(Some(Self {
            root: root.to_owned(),
            desktop,
            speech: files,
        }))
    }

    pub(super) fn matches(&self, digest: &[u8; 32]) -> bool {
        let source = self.root.join("podcastctl.exe");
        self.root.is_absolute()
            && file_digest(&source).ok().flatten().as_ref() == Some(digest)
            && Self::capture(&source).ok().flatten().as_ref() == Some(self)
    }
}

#[cfg(windows)]
pub(super) fn connected() -> Option<Bundle> {
    let paths = Paths::user().ok()?;
    let current = std::env::current_exe().ok()?.canonicalize().ok()?;
    if current != paths.cli() {
        return None;
    }
    let saved: Installation = serde_json::from_slice(&fs::read(paths.manifest()).ok()?).ok()?;
    let bundle = saved.windows_bundle?;
    (file_digest(&current).ok()?? == saved.cli && bundle.matches(&saved.cli)).then_some(bundle)
}

#[cfg(windows)]
pub(crate) fn speech() -> Option<PathBuf> {
    Some(connected()?.root.join("PodcastSpeech").join(RUNTIME[0]))
}

#[cfg(windows)]
pub(super) fn desktop() -> Option<PathBuf> {
    Some(connected()?.root.join(DESKTOP))
}
