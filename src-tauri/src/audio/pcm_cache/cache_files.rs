//! Filesystem policy for the project PCM cache. This module knows which
//! files the cache owns, not which consumer or decoder requested them.
use super::{CACHE_BLOCK_FRAMES, FRAME_BYTES, retained};
use crate::live::{Error, Result};
use std::{
    fs::{File, OpenOptions},
    path::Path,
    time::{Duration, SystemTime},
};

pub(super) fn io_error(error: std::io::Error) -> Error {
    Error::new("PCM_CACHE_IO", error.to_string())
}

use crate::storage::open_regular;

pub(super) fn lock_file(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = open_regular(
        path,
        options.read(true).write(true).create(true).truncate(false),
    )
    .map_err(io_error)?;
    ordinary(&file)?;
    Ok(file)
}
fn ordinary(file: &File) -> Result<()> {
    if !file.metadata().map_err(io_error)?.is_file() {
        return Err(Error::new(
            "PCM_CACHE_IO",
            "缓存不是普通文件，无法安全使用。",
        ));
    }
    Ok(())
}
pub(super) fn cache_file(path: &Path) -> Result<Option<File>> {
    let mut options = OpenOptions::new();
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    match open_regular(path, options.read(true)) {
        Ok(file) => {
            ordinary(&file)?;
            Ok(Some(file))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(io_error(error)),
    }
}

fn cache_stem(stem: &str) -> bool {
    let (hash, block) = stem
        .split_once('-')
        .map_or((stem, None), |(a, b)| (a, Some(b)));
    hash.len() == 64
        && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
        && block.is_none_or(|value| value.parse::<u64>().is_ok())
}

pub(super) fn reclaim_blocks(root: &Path, budget: u64, preserve: &Path) -> Result<()> {
    sweep(root, budget, preserve, false)
}

pub(crate) fn reclaim_audio(root: &Path, budget: u64, preserve: &Path) -> Result<()> {
    sweep(root, budget, preserve, true)
}

fn sweep(root: &Path, budget: u64, preserve: &Path, include_prefix: bool) -> Result<()> {
    let mut files = Vec::new();
    let mut bytes = 0_u64;
    for entry in root.read_dir().map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let name = entry.file_name();
        let Some(stem) = name.to_str().and_then(|name| name.strip_suffix(".f32le")) else {
            continue;
        };
        if (!include_prefix && !stem.contains('-'))
            || !cache_stem(stem)
            || !entry.file_type().map_err(io_error)?.is_file()
        {
            continue;
        }
        let Ok(info) = entry.metadata() else {
            continue;
        };
        bytes = bytes.saturating_add(info.len());
        if entry.path() != preserve {
            files.push((
                info.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                entry.path(),
                info.len(),
            ));
        }
    }
    files.sort_unstable_by_key(|(used, _, _)| *used);
    for (_, path, length) in files {
        if bytes <= budget {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            bytes -= length;
        }
    }
    Ok(())
}

pub(super) fn maintain_block_budget(root: &Path, published: &Path) -> Result<()> {
    let sweep = lock_file(&root.join("block-budget"))?;
    if sweep.try_lock().is_err() {
        return Ok(());
    }
    if sweep.metadata().map_err(io_error)?.len() != 0
        && sweep
            .metadata()
            .map_err(io_error)?
            .modified()
            .ok()
            .and_then(|time| time.elapsed().ok())
            .is_some_and(|age| age < Duration::from_secs(3))
    {
        return Ok(());
    }
    sweep.set_len(1).map_err(io_error)?;
    sweep.set_modified(SystemTime::now()).map_err(io_error)?;
    if let Some(limit) = crate::project::retention::block_budget(root)? {
        // A decoder can still depend on a published prefix. During playback
        // only sweep independent blocks. Reconcile prefixes with exclusive access.
        reclaim_blocks(root, limit, published)?;
    }
    Ok(())
}

pub(crate) fn generated_cache_file(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(stem, extension)| {
        matches!(extension, "f32le" | "lock" | "peaks" | "peaks-lock") && cache_stem(stem)
    }) || name.starts_with("decode-")
}

#[derive(Default, serde::Serialize)]
pub struct Usage {
    pub pcm: u64,
    pub peaks: u64,
    pub other: u64,
}
impl Usage {
    pub fn total(&self) -> u64 {
        self.pcm + self.peaks + self.other
    }
}
#[cfg(test)]
pub(crate) fn size(root: &Path) -> Result<u64> {
    Ok(usage(root)?.total())
}
pub(crate) fn usage(root: &Path) -> Result<Usage> {
    if !root.try_exists().map_err(io_error)? {
        return Ok(Usage::default());
    }
    if !root.symlink_metadata().map_err(io_error)?.is_dir() {
        return Err(Error::new("PCM_CACHE_IO", "缓存目录不可用。"));
    }
    let mut bytes = Usage::default();
    for entry in root.read_dir().map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        if entry.file_type().map_err(io_error)?.is_file()
            && generated_cache_file(&entry.file_name().to_string_lossy())
        {
            let size = entry.metadata().map_err(io_error)?.len();
            match entry.path().extension().and_then(|v| v.to_str()) {
                Some("f32le") => bytes.pcm += size,
                Some("peaks") => bytes.peaks += size,
                _ => bytes.other += size,
            }
        }
    }
    Ok(bytes)
}

pub(crate) fn budget_guard(root: &Path) -> Result<Option<File>> {
    if !root.try_exists().map_err(io_error)? {
        return Ok(None);
    }
    if !root.symlink_metadata().map_err(io_error)?.is_dir() {
        return Err(Error::new("PCM_CACHE_IO", "缓存目录不可用。"));
    }
    let file = lock_file(&root.join("guard"))?;
    file.try_lock()
        .map_err(|_| Error::new("PCM_CACHE_BUSY", "音频正在使用，请稍后调整。"))?;
    Ok(Some(file))
}
pub(crate) fn clear(root: &Path) -> Result<u64> {
    if !root.try_exists().map_err(io_error)? {
        if !crate::project::retention::pinned(root) {
            return Ok(0);
        }
        retained::ensure_guard(root)?;
    }
    if !root.symlink_metadata().map_err(io_error)?.is_dir() {
        return Err(Error::new("PCM_CACHE_IO", "缓存目录不可用。"));
    }
    let guard = lock_file(&root.join("guard"))?;
    match guard.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => {
            return Err(Error::new(
                "PCM_CACHE_BUSY",
                "音频正在准备、试听或导出，请结束操作后重试。",
            ));
        }
        Err(std::fs::TryLockError::Error(error)) => return Err(io_error(error)),
    }
    if let Some(db) = crate::project::retention::database(root) {
        crate::project::retention::disable(&db)?;
    }
    let mut removed = 0;
    for entry in root.read_dir().map_err(io_error)? {
        let entry = entry.map_err(io_error)?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if generated_cache_file(&name) && entry.file_type().map_err(io_error)?.is_file() {
            let bytes = entry.metadata().map_err(io_error)?.len();
            std::fs::remove_file(entry.path()).map_err(io_error)?;
            removed += bytes;
        }
    }
    Ok(removed)
}

pub(super) fn cached_prefix(
    path: &Path,
    required: u64,
    maximum: u64,
) -> Result<Option<(File, u64)>> {
    let Some(file) = cache_file(path)? else {
        return Ok(None);
    };
    let bytes = file.metadata().map_err(io_error)?.len();
    let frames = bytes / FRAME_BYTES;
    let complete_block = frames == maximum || frames.is_multiple_of(CACHE_BLOCK_FRAMES);
    Ok(
        (bytes % FRAME_BYTES == 0 && complete_block && (required..=maximum).contains(&frames))
            .then_some((file, frames)),
    )
}

// One per long task, before taking any reader locks. Drop also handles cancellation.
pub(crate) struct ReclaimOnIdle<'a>(pub &'a Path);
impl Drop for ReclaimOnIdle<'_> {
    fn drop(&mut self) {
        if crate::project::retention::database(self.0).is_some()
            && let Ok(Some(_guard)) = budget_guard(self.0)
            && let Ok(Some(limit)) = crate::project::retention::block_budget(self.0)
        {
            let _ = reclaim_audio(self.0, limit, Path::new(""));
        }
    }
}

pub(super) fn reconcile_idle(root: &Path, guard: &File) -> Result<()> {
    if crate::project::retention::database(root).is_none() || guard.try_lock().is_err() {
        return Ok(());
    }
    let result = (|| {
        let marker = lock_file(&root.join("audio-budget"))?;
        if marker.metadata().map_err(io_error)?.len() != 0
            && marker
                .metadata()
                .map_err(io_error)?
                .modified()
                .ok()
                .and_then(|time| time.elapsed().ok())
                .is_some_and(|age| age < Duration::from_secs(30))
        {
            return Ok(());
        }
        if let Some(limit) = crate::project::retention::block_budget(root)? {
            reclaim_audio(root, limit, Path::new(""))?;
        }
        marker.set_len(1).map_err(io_error)?;
        marker.set_modified(SystemTime::now()).map_err(io_error)
    })();
    guard.unlock().map_err(io_error)?;
    result
}

pub(super) fn transient_prefix(root: &Path, bytes: u64) -> bool {
    bytes >= (512 << 20)
        && matches!(crate::project::retention::block_budget(root), Ok(Some(limit)) if bytes>limit)
}
