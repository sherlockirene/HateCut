//! Only discontinuities in the composed sequence. Never fade a seek, page,
//! cache block, continuous split or the beginning/end of a recording.
use super::{Error, Range, Result, Sequence};
impl Sequence {
    pub(super) fn reverse_smoothing(&mut self, expected: &Self, desired: &Self) -> Result<()> {
        if expected.smooth != desired.smooth {
            if self.smooth != expected.smooth {
                return Err(Error::new("UNDO_CONFLICT", "剪口平滑设置已改变。"));
            }
            self.smooth = desired.smooth;
        }
        Ok(())
    }
    pub(super) fn joins(&self, range: Range) -> Vec<u64> {
        if !self.smooth {
            return vec![];
        }
        let mut frame = 0;
        self.clips
            .windows(2)
            .filter_map(|pair| {
                let (a, b) = (&pair[0], &pair[1]);
                frame += a.source_end_frame - a.source_start_frame;
                let discontinuity = a.source_id != b.source_id
                    || a.stream != b.stream
                    || a.source_end_frame != b.source_start_frame;
                (discontinuity
                    && frame.saturating_add(crate::wave::FADE) > range.start
                    && frame < range.end.saturating_add(crate::wave::FADE))
                .then_some(frame)
            })
            .collect()
    }
}
