use super::*;
use axum::{
    body::Body,
    response::{IntoResponse, Response},
};
use http_body_util::BodyExt;
use serde_json::json;
use tokio::io::AsyncWriteExt;

const IO: StatusCode = StatusCode::INSUFFICIENT_STORAGE;
const INVALID: StatusCode = StatusCode::UNSUPPORTED_MEDIA_TYPE;

pub(super) async fn export(
    Extension(s): Extension<Shared>,
    Json(revision): Json<u64>,
) -> Http<Response> {
    let permit = s
        .export
        .clone()
        .try_acquire_owned()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let file = work(move || {
        let _permit = permit;
        let dir = tempfile::tempdir().map_err(|_| IO)?;
        let path = dir.path().join("HateCut.wav");
        s.store()?
            .timeline_render(revision, None, &path)
            .map_err(|_| StatusCode::CONFLICT)?;
        std::fs::File::open(path).map_err(|_| IO)
    })
    .await?;
    let stream = tokio_util::io::ReaderStream::new(tokio::fs::File::from_std(file));
    Ok((
        [
            ("content-type", "audio/wav"),
            ("content-disposition", "attachment; filename=HateCut.wav"),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

fn format(bytes: &[u8]) -> Http<&'static str> {
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        Ok("wav")
    } else if bytes.starts_with(b"fLaC") {
        Ok("flac")
    } else if bytes.starts_with(b"ID3")
        || (bytes.len() > 1 && bytes[0] == 255 && bytes[1] & 0xe6 == 0xe2)
    {
        Ok("mp3")
    } else if bytes.get(4..8) == Some(b"ftyp") {
        Ok("m4a")
    } else {
        Err(INVALID)
    }
}

pub(super) async fn upload(Extension(s): Extension<Shared>, mut body: Body) -> Http<Json<Value>> {
    if s.uploaded {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut child = s.child.try_lock().map_err(|_| StatusCode::CONFLICT)?;
    if child.is_some() {
        return Err(StatusCode::CONFLICT);
    }
    let project = s.path.canonicalize().map_err(|_| IO)?;
    let parent = project.parent().ok_or(IO)?;
    let folder = tempfile::Builder::new()
        .prefix("HateCut-upload-")
        .tempdir_in(parent)
        .map_err(|_| IO)?;
    let raw = folder.path().join("source");
    let mut output = tokio::fs::File::create(&raw).await.map_err(|_| IO)?;
    let mut size = 0usize;
    let mut header = Vec::new();
    while let Some(frame) = tokio::time::timeout(std::time::Duration::from_secs(45), body.frame())
        .await
        .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
    {
        let Ok(bytes) = frame.map_err(|_| INVALID)?.into_data() else {
            continue;
        };
        size += bytes.len();
        if size > 512 * 1024 * 1024 {
            return Err(StatusCode::PAYLOAD_TOO_LARGE);
        }
        header.extend_from_slice(&bytes[..bytes.len().min(16 - header.len())]);
        output.write_all(&bytes).await.map_err(|_| IO)?;
    }
    output.flush().await.map_err(|_| IO)?;
    drop(output);
    let file = raw.with_extension(format(&header)?);
    std::fs::rename(raw, &file).map_err(|_| IO)?;
    let original = s.clone();
    let new = work(move || {
        original.store()?;
        let (path, _) =
            Store::create_single_recording(folder.path(), "录音", file).map_err(|_| INVALID)?;
        let access = Arc::new(Access {
            identity: crate::agent::identity(&path).map_err(|_| IO)?,
            path,
            key: token().map_err(|_| IO)?,
            pin: String::new(),
            paired: true.into(),
            active: original.active.clone(),
            start: original.start,
            changed: false.into(),
            export: original.export.clone(),
            child: Default::default(),
            uploaded: true,
            speech: Mutex::new("running"),
        });
        let _ = folder.keep();
        Ok(access)
    })
    .await?;
    *child = Some(new.clone());
    let result = json!({"key":new.key});
    tokio::task::spawn_blocking(move || {
        let run = || -> Result<()> {
            Store::speech_handoff_models()?;
            let store = Store::open(&new.path)?;
            store.speech_prepare()?;
            store.speech_run()
        };
        *new.speech.lock().unwrap() = match run() {
            Ok(()) => "done",
            Err(e) => e.code,
        };
    });
    Ok(Json(result))
}
pub(super) async fn progress(Extension(s): Extension<Shared>) -> Http<Json<Value>> {
    work(move || {
        let jobs = s
            .store()?
            .speech_status()
            .map_err(|_| StatusCode::CONFLICT)?;
        let summary = jobs
            .into_iter()
            .map(|job| {
                let data = serde_json::to_value(job).map_err(|_| IO)?;
                Ok(json!({
                    "done": data["done"],
                    "queued": data["queued"],
                    "running": data["running"],
                    "failed": data["failed"],
                    "paused": data["paused"],
                }))
            })
            .collect::<Http<Vec<_>>>()?;
        Ok(Json(
            json!({"state": *s.speech.lock().unwrap(), "jobs": summary}),
        ))
    })
    .await
}
