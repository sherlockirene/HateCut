//! Reject even single-channel activity before consulting the optional native detector.
use super::{Asset, Profiles, Result, Worker, instance, pcm_windows, speech_audio};
use super::{Request, refine_cue, units};
use crate::editing::manuscript_projection::Word;
use std::path::Path;
pub(in crate::project) struct Detector {
    _scope: pcm_windows::Scope,
    profiles: Option<Profiles>,
    alignment: Option<Worker>,
    pub(in crate::project) checks: usize,
    worker: Option<Worker>,
}
impl Detector {
    pub(in crate::project) fn new() -> Self {
        Self {
            _scope: pcm_windows::scope(),
            alignment: None,
            checks: 0,
            profiles: Profiles::load().ok().filter(Profiles::managed_native),
            worker: None,
        }
    }
    pub(in crate::project) fn profiles(&self) -> Option<&Profiles> {
        self.profiles.as_ref()
    }
    pub(in crate::project) fn ready(&self) -> bool {
        self.profiles.is_some()
    }
    pub(in crate::project) fn pause(
        &mut self,
        root: &Path,
        asset: &Asset,
        left: &Word,
        right: &Word,
        keep: u64,
    ) -> Result<Option<u64>> {
        let start = left.source_end_frame;
        let end = right.source_start_frame;
        let gap = end - start;
        let middle =
            |this: &mut Self, k: u64| this.quiet(root, asset, start + k / 2, end - (k - k / 2));
        if middle(self, keep)? {
            return Ok(Some(keep));
        }
        // Only retry an edge conflict. Never turn sustained activity into a cut.
        let cap = keep.max(2 * 625 * 48);
        if !self.ready() || gap < cap + 200 * 48 || cap == keep || !middle(self, cap)? {
            return Ok(None);
        }
        self.checks += 1;
        let Some(a) = self.edge(root, asset, left, true)? else {
            return Ok(None);
        };
        let Some(b) = self.edge(root, asset, right, false)? else {
            return Ok(None);
        };
        let Some(k) = guarded_keep(gap, keep, a, b) else {
            return Ok(None);
        };
        if k <= keep || !middle(self, k)? {
            return Ok(None);
        }
        Ok(Some(k))
    }

    fn edge(&mut self, root: &Path, asset: &Asset, w: &Word, left: bool) -> Result<Option<u64>> {
        let Some(chars) = units(&w.text) else {
            return Ok(None);
        };
        let Some(p) = &self.profiles else {
            return Ok(None);
        };
        let start = w
            .source_start_frame
            .saturating_sub(if left { 0 } else { 500 * 48 })
            * 1000
            / 48;
        let end = (w.source_end_frame + if left { 500 * 48 } else { 0 }) * 1000 / 48;
        if end <= start || end - start > p.align.input_limit_us() {
            return Ok(None);
        }
        let audio = speech_audio(
            root,
            asset,
            asset.media.primary_stream_index,
            start..end,
            || false,
        )?;
        let items = instance(&mut self.alignment, &p.align)?.infer(
            Request::Align {
                audio: audio.path(),
                units: &chars,
            },
            || false,
        )?;
        let cue = crate::media::Word {
            id: w.word_id.clone(),
            text: w.text.clone(),
            start_us: start as i64,
            end_us: end as i64,
            character_timed: false,
        };
        let Ok(words) = refine_cue(&cue, &items, start as i64, start as i64, end as i64) else {
            return Ok(None);
        };
        let spill = if left {
            (words.last().unwrap().end_us as u64 * 48)
                .div_ceil(1000)
                .saturating_sub(w.source_end_frame)
        } else {
            w.source_start_frame
                .saturating_sub(words[0].start_us as u64 * 48 / 1000)
        };
        Ok(Some(spill))
    }
    fn quiet(&mut self, root: &Path, asset: &Asset, start: u64, end: u64) -> Result<bool> {
        let stream = asset.media.primary_stream_index;
        let pcm = pcm_windows::read(root, asset, stream, start, (end - start) as usize, || false)?;
        if !quiet_pcm(pcm.bytes()) {
            return Ok(false);
        }
        if let Some(profile) = self.profiles.as_ref().and_then(|p| p.vad.as_ref()) {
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

#[test]
fn corrected_edges_can_only_increase_protection() {
    for ms in [0, 50, 100, 200, 350, 500] {
        let gap = 3000 * 48;
        let initial = 450 * 48;
        let spill = ms * 48;
        let keep = guarded_keep(gap, initial, spill, 0).unwrap();
        assert!(keep >= initial && keep / 2 >= spill + 125 * 48);
        assert_eq!(Some(keep), guarded_keep(gap, initial, 0, spill));
    }
    assert_eq!(guarded_keep(1000 * 48, 450 * 48, 500 * 48, 0), None);
}

fn guarded_keep(gap: u64, initial: u64, left: u64, right: u64) -> Option<u64> {
    let keep = initial.max(2 * (left.max(right) + 125 * 48));
    (keep + 200 * 48 <= gap).then_some(keep)
}
