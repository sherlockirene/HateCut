use super::*;
use crate::{timeline::EditCommand, wave::Range};
use serde_json::{Value, json};
use std::{path::Path, process::Command};
use tauri::{
    WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody},
    test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets},
    webview::InvokeRequest,
};

fn multitrack_fixture(path: &Path) {
    // Two different envelopes, the selected 44.1 kHz AAC track starts late.
    // Ordinary Matroska clusters are intentionally not aligned with the cut.
    let second = "aevalsrc='if(lt(t,65),0.2,0.65)*sin(2*PI*390*t)':s=44100:d=127";
    let output = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=f=840:d=133:r=44100",
            "-itsoffset",
            "1.17",
            "-f",
            "lavfi",
            "-i",
            second,
            "-map",
            "0:a",
            "-map",
            "1:a",
            "-c:a",
            "aac",
        ])
        .arg(path)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn desktop_cut_ipc_reads_real_late_matroska_windows_on_the_selected_cold_track() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("synthetic.mkv");
    let path = temp.path().join("cold.podedit");
    multitrack_fixture(&source);
    let store = Store::create_empty(&path).unwrap();
    store.add_asset(&source, Some(1)).unwrap();
    let range = Range {
        start: 3_183_568,
        end: 3_200_368,
    };
    let near_stream_eof = Range {
        start: 6_093_600,
        end: 6_113_280,
    };
    let past_stream_eof = Range {
        start: 6_278_400,
        end: 6_283_200,
    };
    store
        .timeline_desktop_edit(
            store.snapshot().unwrap().revision,
            EditCommand::DeleteRanges {
                ranges: vec![range, near_stream_eof, past_stream_eof],
            },
        )
        .unwrap();
    let project = store.timeline_document().unwrap();
    let traces = project["editTraces"].as_array().unwrap();
    let delete_id = &traces[0]["deleteId"];
    let cache = crate::pcm_cache::directory(&path);
    assert!(!cache.exists());

    // Invoke exactly the shipped async command and JSON contract. Only the
    // macOS window runtime is mocked; real Store + FFmpeg are used.
    let app = mock_builder()
        .enable_macos_default_menu(false)
        .invoke_handler(tauri::generate_handler![
            timeline_cut_audio,
            timeline_gap_preview,
            timeline_deleted_audio,
            timeline_deleted_audition
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let view = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let deleted = |cmd: &str, input: Value| {
        get_ipc_response(
            &view,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: InvokeBody::Json(
                    json!({"path":path,"revision":project["revision"],"input":input}),
                ),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .unwrap()
    };
    let peaks = deleted("timeline_deleted_audio", json!({"deleteId":delete_id}))
        .deserialize::<Value>()
        .unwrap();
    assert_eq!(peaks["detail"].as_array().unwrap().len(), 320);
    assert_eq!(peaks["window"]["end"], range.end - range.start);
    let invoke = |delete_id: &Value, edge: &str| {
        let request = InvokeRequest {
            cmd: "timeline_cut_audio".into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: InvokeBody::Json(json!({
                "path": path, "revision": project["revision"],
                "target": {"kind":"endpoint","deleteId":delete_id,"edge":edge},
            })),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        };
        get_ipc_response(&view, request).map(|response| response.deserialize::<Value>().unwrap())
    };

    for (edge, frame) in [("left", range.start), ("right", range.end)] {
        let result = invoke(delete_id, edge).unwrap();
        assert_eq!(result["boundary"]["frame"], frame);
        assert_eq!(result["stream"], 1);
        assert_eq!(
            result["display"],
            json!({"start":frame-240000,"end":frame+240000})
        );
        let actual = result["detail"]
            .as_array()
            .unwrap_or_else(|| panic!("late cold audio: {result}"));
        assert_eq!(actual.len(), 320);
        let earlier = actual[80].as_f64().unwrap();
        let later = actual[250].as_f64().unwrap();
        // FFmpeg converts mono to stereo according to its existing mix. The
        // ratio proves this is the intended track and timed envelope, not the
        // other constant-amplitude track, silence, or an early MKV cluster.
        assert!(
            earlier > 0.08 && later > earlier * 2.5,
            "{earlier} -> {later}"
        );
        assert!(result.get("waveformErrorCode").is_none());
    }
    // The selected track ends around 128.19s, before the container. The
    // left edge's two-second window fits, but the right edge deliberately
    // needs the one-second retry (with margin on both sides of codec delay).
    for (edge, frame, radius) in [
        ("left", near_stream_eof.start, 48_000),
        ("right", near_stream_eof.end, 24_000),
    ] {
        let near = invoke(&traces[1]["deleteId"], edge).unwrap();
        assert_eq!(
            near["waveformSpan"],
            json!({"start":frame-radius,"end":frame+radius}),
            "{edge}: {near}"
        );
        assert_eq!(
            near["display"],
            json!({"start":frame-240000,"end":frame+240000})
        );
        let peaks = near["detail"].as_array().unwrap();
        assert_eq!(peaks.len(), 320);
        assert!(peaks.iter().all(|peak| peak.as_f64().unwrap() > 0.1));
        assert!(near.get("waveformErrorCode").is_none());
        assert_eq!(near["boundary"]["frame"], frame);
    }
    let incomplete = invoke(&traces[2]["deleteId"], "left").unwrap();
    assert_eq!(incomplete["waveformErrorCode"], "CUT_WAVEFORM_INCOMPLETE");
    assert!(incomplete.get("detail").is_none());
    assert!(
        !incomplete["waveformError"]
            .as_str()
            .unwrap()
            .contains("找不到")
    );
    assert!(
        !cache.exists(),
        "opening a cold cut must not prepare the whole track"
    );
    assert_eq!(store.timeline_document().unwrap(), project);

    // Explicit playback may populate the rendered PCM cache.
    let bytes = deleted(
        "timeline_deleted_audition",
        json!({"deleteId":delete_id,"range":{"start":0,"end":9600},"context":true}),
    )
    .deserialize::<Vec<u8>>()
    .unwrap();
    assert_eq!(&bytes[..4], b"RIFF");
    assert_eq!(store.timeline_document().unwrap(), project);

    let gap=get_ipc_response(&view,InvokeRequest {
        cmd:"timeline_gap_preview".into(),callback:CallbackFn(0),error:CallbackFn(1),url:"tauri://localhost".parse().unwrap(),
        body:InvokeBody::Json(json!({"path":path,"revision":project["revision"],"range":{"start":48000,"end":96000}})),
        headers:Default::default(),invoke_key:INVOKE_KEY.into(),
    }).unwrap().deserialize::<Vec<u8>>().unwrap();
    assert_eq!(&gap[..4], b"RIFF");
    assert_eq!(store.timeline_document().unwrap(), project);

    // Simulate an original that was disconnected only after the project opened.
    std::fs::rename(&source, temp.path().join("disconnected.mkv")).unwrap();
    let missing = invoke(delete_id, "left").unwrap_err();
    assert_eq!(missing["code"], "CUT_SOURCE_MISSING", "{missing}");
    assert!(
        !missing["message"]
            .as_str()
            .unwrap()
            .contains("synthetic.mkv")
    );
}
