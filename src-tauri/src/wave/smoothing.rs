// Apply the smaller envelope at very close joins. Each channel gets the
// same gain at the same absolute frame, independently of render pagination.
use super::{FRAME_BYTES, RATE};
pub(crate) const FADE: u64 = RATE * 3 / 1000;

pub(super) fn apply(block: &mut [u8], start: u64, joins: &[u64]) {
    if joins.is_empty() {
        return;
    }
    let end = start + block.len() as u64 / FRAME_BYTES;
    let mut i = joins.partition_point(|&p| p.saturating_add(FADE) <= start);
    if i == joins.len() || joins[i] >= end.saturating_add(FADE) {
        return;
    }
    for (offset, frame) in block.as_chunks_mut::<8>().0.iter_mut().enumerate() {
        let at = start + offset as u64;
        while i < joins.len() && joins[i] <= at {
            i += 1
        }
        let prev = if i == 0 { FADE } else { at - joins[i - 1] };
        let next = joins.get(i).map_or(FADE, |p| p - at - 1);
        let distance = prev.min(next);
        if distance >= FADE {
            continue;
        }
        let gain = 0.5 - 0.5 * (std::f32::consts::PI * distance as f32 / FADE as f32).cos();
        for channel in frame.as_chunks_mut::<4>().0 {
            *channel = (f32::from_le_bytes(*channel) * gain).to_le_bytes();
        }
    }
}

#[test]
fn click_and_window() {
    let mut raw: Vec<_> = (0..2000)
        .flat_map(|i| if i < 1000 { 1f32 } else { -1f32 }.to_le_bytes())
        .collect();
    let mut window = raw[488 * 8..572 * 8].to_vec();
    let original = raw.clone();
    apply(&mut raw, 0, &[]);
    assert_eq!(raw, original);
    apply(&mut raw, 0, &[500, 545]);
    apply(&mut window, 488, &[500, 545]);
    assert_eq!(window, raw[488 * 8..572 * 8]);
    assert!(
        raw[499 * 8..501 * 8]
            .as_chunks::<4>()
            .0
            .iter()
            .all(|c| f32::from_le_bytes(*c) == 0.0)
    );
    assert_eq!(raw[..356 * 8], original[..356 * 8]);
    assert_eq!(raw[689 * 8..], original[689 * 8..]);
    for frame in raw.as_chunks::<8>().0 {
        assert_eq!(frame[..4], frame[4..]);
    }
}
