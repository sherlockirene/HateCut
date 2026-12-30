//! Read the same sequential FFmpeg output as the prefix cache, without
//! materializing a multi-hour source. Never seek compressed input at cuts.
use super::*;
use crate::media::ffmpeg::{self, PcmDecoder};

pub(crate) enum ExportReader {
    Cached(CachedPcm),
    Pipe(PcmDecoder, u64),
}
impl ExportReader {
    pub(crate) fn new(root: &Path, asset: &Asset, stream: usize, end: u64) -> Result<Self> {
        asset.track(stream)?;
        let max = source_frames(asset)?;
        if end == 0 || end > max {
            return Err(Error::new("INVALID_WAVE_RANGE", "导出位置超出源音频范围。"));
        }
        let path = root.join(format!("{}.f32le", media_key(asset, stream)?));
        if root.is_dir() {
            let guard = lock_file(&root.join("guard"))?;
            guard.lock_shared().map_err(io_error)?;
            if let Some((file, _)) = cached_prefix(&path, end, max)? {
                return Ok(Self::Cached(CachedPcm {
                    file,
                    _project_guard: guard,
                }));
            }
        }
        let args = decode_args(asset, stream, end, Path::new("pipe:1"));
        let decoder = ffmpeg::start_pcm(&args.iter().map(|s| s.as_os_str()).collect::<Vec<_>>())?;
        Ok(Self::Pipe(decoder, 0))
    }
    pub(crate) fn read(&mut self, start: u64, block: &mut [u8]) -> Result<()> {
        match self {
            Self::Cached(pcm) => read_bytes(&mut pcm.file, start, block),
            Self::Pipe(decoder, pos) => {
                let target = start * FRAME_BYTES;
                let gap = target
                    .checked_sub(*pos)
                    .ok_or_else(|| Error::new("INVALID_WAVE_RANGE", "音频读取顺序异常。"))?;
                let pipe = decoder.stdout();
                if gap > 0 {
                    std::io::copy(&mut pipe.take(gap), &mut std::io::sink()).map_err(io_error)?;
                }
                pipe.read_exact(block).map_err(io_error)?;
                *pos = target + block.len() as u64;
                Ok(())
            }
        }
    }
    pub(crate) fn finish(self) -> Result<()> {
        if let Self::Pipe(decoder, _) = self {
            decoder.finish()?;
        }
        Ok(())
    }
}
