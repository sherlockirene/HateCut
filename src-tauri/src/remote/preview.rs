//! Browser-only proxy encoding. Keep the timeline renderer as the only mixer.
use ogg::{
    PacketWriteEndInfo::{EndPage, EndStream, NormalPacket},
    PacketWriter,
};
use opus::{Application, Bitrate, Channels, Encoder};

const RATE: u32 = 48000;
const FRAME: usize = 960; // 20 ms per channel

pub(super) fn encode(wav: &[u8]) -> Option<Vec<u8>> {
    let reader = hound::WavReader::new(wav).ok()?;
    let spec = reader.spec();
    if spec.channels != 2
        || spec.sample_rate != RATE
        || spec.bits_per_sample != 16
        || spec.sample_format != hound::SampleFormat::Int
        || reader.duration() == 0
    {
        return None;
    }
    let mut encoder = Encoder::new(RATE, Channels::Stereo, Application::Audio).ok()?;
    encoder.set_bitrate(Bitrate::Bits(96000)).ok()?;
    encoder.set_complexity(5).ok()?;
    let skip = u16::try_from(encoder.get_lookahead().ok()?).ok()?;
    let mut header = b"OpusHead\x01\x02".to_vec();
    header.extend(skip.to_le_bytes());
    header.extend(RATE.to_le_bytes());
    header.extend([0, 0, 0]); // unity gain, stereo mapping
    let mut out = PacketWriter::new(Vec::new());
    out.write_packet(header, 1, EndPage, 0).ok()?;
    out.write_packet(
        b"OpusTags\x07\0\0\0HateCut\0\0\0\0".as_slice(),
        1,
        EndPage,
        0,
    )
    .ok()?;
    // Drain lookahead with zeros. The final granule discards only padding.
    let frames = reader.duration() as usize;
    let total = frames + usize::from(skip);
    let mut samples = reader.into_samples::<i16>();
    for start in (0..total).step_by(FRAME) {
        let mut block = [0i16; FRAME * 2];
        for sample in &mut block[..frames.saturating_sub(start).min(FRAME) * 2] {
            *sample = samples.next()?.ok()?;
        }
        let mut packet = vec![0; 4000];
        let size = encoder.encode(&block, &mut packet).ok()?;
        packet.truncate(size);
        let end = (start + FRAME).min(total);
        out.write_packet(
            packet,
            1,
            if end == total {
                EndStream
            } else {
                NormalPacket
            },
            end as u64,
        )
        .ok()?;
    }
    Some(out.into_inner())
}

#[test]
fn preview_preserves_exact_granules_and_compresses_stereo() {
    for frames in [1, 959, 960, 96001] {
        let mut bytes = std::io::Cursor::new(Vec::new());
        let mut w = hound::WavWriter::new(
            &mut bytes,
            hound::WavSpec {
                channels: 2,
                sample_rate: RATE,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for i in 0..frames {
            let sample = ((i as f32 * 0.06).sin() * 10000.) as i16;
            w.write_sample(sample).unwrap();
            w.write_sample(-sample).unwrap();
        }
        w.finalize().unwrap();
        let data = encode(bytes.get_ref()).unwrap();
        if frames > 960 {
            assert!(data.len() < 40000);
        }
        let mut stream = ogg::PacketReader::new(std::io::Cursor::new(data));
        let head = stream.read_packet_expected().unwrap();
        let skip = u16::from_le_bytes([head.data[10], head.data[11]]);
        assert!(skip > 0);
        assert!(
            stream
                .read_packet_expected()
                .unwrap()
                .data
                .starts_with(b"OpusTags")
        );
        loop {
            let p = stream.read_packet_expected().unwrap();
            if p.last_in_stream() {
                assert_eq!(p.absgp_page(), frames + u64::from(skip));
                break;
            }
        }
    }
    assert!(encode(b"invalid").is_none());
}
