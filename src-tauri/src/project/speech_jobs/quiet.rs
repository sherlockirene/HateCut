//! Reject even single-channel activity before consulting the optional native detector.
use super::{Asset, Profiles, Result, Worker, instance, pcm_windows, speech_audio};
use std::path::Path;
pub(in crate::project) struct Detector {
    _scope: pcm_windows::Scope,
    profile: Option<crate::speech::Profile>,
    worker: Option<Worker>,
}
impl Detector {
    pub(in crate::project) fn new() -> Self {
        Self {
            _scope: pcm_windows::scope(),
            profile: Profiles::load()
                .ok()
                .filter(Profiles::managed_native)
                .and_then(|p| p.vad),
            worker: None,
        }
    }
    pub(in crate::project) fn quiet(
        &mut self,
        root: &Path,
        asset: &Asset,
        start: u64,
        end: u64,
    ) -> Result<bool> {
        let stream = asset.media.primary_stream_index;
        let pcm = pcm_windows::read(root, asset, stream, start, (end - start) as usize, || false)?;
        if !quiet_pcm(pcm.bytes()) {
            return Ok(false);
        }
        if let Some(profile) = &self.profile {
            let proxy = speech_audio(
                root,
                asset,
                stream,
                start * 1000 / 48..end * 1000 / 48,
                || false,
            )?;
            return Ok(instance(&mut self.worker, profile)?
                .detect(proxy.path(), || false)?
                .is_empty());
        }
        Ok(true)
    }
}
fn quiet_pcm(bytes: &[u8]) -> bool {
    !bytes.is_empty()
        && bytes.chunks(960 * 8).all(|block| {
            let mut energy = [0.0f64; 2];
            for (index, chunk) in block.as_chunks::<4>().0.iter().enumerate() {
                let v = f32::from_le_bytes(*chunk);
                if !v.is_finite() || v.abs() > 0.025 {
                    return false;
                }
                energy[index % 2] += f64::from(v).powi(2);
            }
            energy
                .into_iter()
                .all(|sum| sum < 0.004f64.powi(2) * (block.len() / 8) as f64)
        })
}
#[test]
fn stereo_quiet_gate() {
    let mut pcm = vec![0; 960 * 8];
    assert!(quiet_pcm(&pcm));
    pcm[4..8].copy_from_slice(&0.2f32.to_le_bytes());
    assert!(!quiet_pcm(&pcm));
    pcm[..4].copy_from_slice(&(-0.2f32).to_le_bytes());
    assert!(!quiet_pcm(&pcm));
}
