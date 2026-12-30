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
    Extension(device): Extension<Peer>,
    Extension(s): Extension<Shared>,
    Json(revision): Json<u64>,
) -> Http<Response> {
    stream(render(s.clone(), revision).await?, s, device)
}

pub(super) struct Download {
    pub device: Peer,
    id: String,
    created: Instant,
    file: std::fs::File,
}

impl Download {
    fn valid(&self, id: &str) -> bool {
        self.device.valid() && self.id == id && self.created.elapsed().as_secs() < 60
    }
}

#[test]
fn download_expires_before_collection() {
    let mut ticket = Download {
        device: devices::Device::new("").unwrap(),
        id: "once".into(),
        created: Instant::now(),
        file: tempfile::tempfile().unwrap(),
    };
    assert!(ticket.valid("once"));
    assert!(!ticket.valid("other"));
    ticket.created -= std::time::Duration::from_secs(60);
    assert!(!ticket.valid("once"));
}

pub(super) async fn ticket(
    Extension(device): Extension<Peer>,
    State(root): State<Shared>,
    Extension(s): Extension<Shared>,
    Json(revision): Json<u64>,
) -> Http<String> {
    let file = render(s, revision).await?;
    let id = token()?;
    let mut pending = root.download.lock().unwrap();
    device.check()?;
    if !root.valid() {
        return Err(StatusCode::UNAUTHORIZED.into());
    }
    if pending.is_some() {
        return Err(StatusCode::TOO_MANY_REQUESTS.into());
    }
    *pending = Some(Download {
        device,
        id: id.clone(),
        created: Instant::now(),
        file,
    });
    let weak = Arc::downgrade(&root);
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        if let Some(root) = weak.upgrade() {
            root.download
                .lock()
                .unwrap()
                .take_if(|d| d.created.elapsed().as_secs() >= 60);
        }
    });
    Ok(id)
}

pub(super) async fn download(
    State(root): State<Shared>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Http<Response> {
    let download = root
        .download
        .lock()
        .unwrap()
        .take_if(|d| root.valid() && d.valid(&id))
        .ok_or(StatusCode::NOT_FOUND)?;
    stream(download.file, root, download.device)
}

async fn render(s: Shared, revision: u64) -> Http<std::fs::File> {
    let permit = s
        .export
        .clone()
        .try_acquire_owned()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    work(move || {
        let _permit = permit;
        let dir = tempfile::tempdir().map_err(|_| IO)?;
        let path = dir.path().join("HateCut.wav");
        s.store()?.timeline_render(revision, None, &path)?;
        Ok(std::fs::File::open(path).map_err(|_| IO)?)
    })
    .await
}

struct SessionFile {
    device: Peer,
    access: Shared,
    file: tokio::fs::File,
}

impl tokio::io::AsyncRead for SessionFile {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        if !self.device.valid() || !self.access.valid() {
            return std::task::Poll::Ready(Err(std::io::ErrorKind::PermissionDenied.into()));
        }
        std::pin::Pin::new(&mut self.file).poll_read(cx, buf)
    }
}

fn stream(file: std::fs::File, access: Shared, device: Peer) -> Http<Response> {
    let size = file.metadata().map_err(|_| IO)?.len().to_string();
    let stream = tokio_util::io::ReaderStream::new(SessionFile {
        access,
        device,
        file: tokio::fs::File::from_std(file),
    });
    Ok((
        [
            ("content-type", "audio/wav"),
            ("content-length", size.as_str()),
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
        Err(INVALID.into())
    }
}

async fn receive(
    device: &Peer,
    s: &Access,
    mut body: Body,
    output: &mut (impl tokio::io::AsyncWrite + Unpin),
) -> Http<Vec<u8>> {
    let mut size = 0usize;
    let mut header = Vec::new();
    while let Some(frame) = tokio::time::timeout(std::time::Duration::from_secs(45), body.frame())
        .await
        .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
    {
        device.check()?;
        if !s.valid() {
            return Err(StatusCode::UNAUTHORIZED.into());
        }
        let Ok(bytes) = frame.map_err(|_| INVALID)?.into_data() else {
            continue;
        };
        size += bytes.len();
        if size > 512 * 1024 * 1024 {
            return Err(StatusCode::PAYLOAD_TOO_LARGE.into());
        }
        header.extend_from_slice(&bytes[..bytes.len().min(16 - header.len())]);
        output.write_all(&bytes).await.map_err(|_| IO)?;
    }
    output.flush().await.map_err(|_| IO)?;
    Ok(header)
}

pub(super) async fn upload(
    Extension(device): Extension<Peer>,
    State(s): State<Shared>,
    headers: HeaderMap,
    body: Body,
) -> Http<(StatusCode, Json<Value>)> {
    use upload_receipt::Outcome;
    let permit = s
        .upload
        .clone()
        .try_acquire_owned()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let processing = headers
        .get("x-processing")
        .map(|h| serde_json::from_slice::<serde_json::Value>(h.as_bytes()).map_err(|_| INVALID))
        .transpose()?;
    if let Some(input) = &processing {
        Store::validate_processing(input.clone()).map_err(|_| INVALID)?;
    }
    let reservation = match upload_receipt::reserve(&s, &headers, &device.id, processing.as_ref()) {
        Ok(Outcome::Start(ticket)) => ticket,
        other => {
            // HTTP/1 clients may lose the response to EPIPE if still writing.
            // Consume retries with the same limits, without another file or project.
            receive(&device, &s, body, &mut tokio::io::sink()).await?;
            return match other {
                Ok(Outcome::Done(id)) => Ok((StatusCode::OK, Json(json!({"id":id})))),
                Ok(Outcome::Pending) => {
                    Ok((StatusCode::ACCEPTED, Json(json!({"state":"pending"}))))
                }
                Err(error) => Err(error),
                Ok(Outcome::Start(_)) => unreachable!(),
            };
        }
    };
    let title = headers
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            tauri::Url::parse(&format!("https://localhost/?n={v}"))
                .ok()
                .and_then(|url| url.query_pairs().next().map(|(_, name)| name.into_owned()))
        })
        .unwrap_or_else(|| "录音".into());
    let title = title
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
        .take(48)
        .collect::<String>();
    let title = if title.is_empty() {
        "录音".into()
    } else {
        title
    };
    let project = s.path.canonicalize().map_err(|_| IO)?;
    let parent = if project.is_dir() {
        project.as_path()
    } else {
        project.parent().ok_or(IO)?
    };
    let folder = tempfile::Builder::new()
        .prefix("HateCut-upload-")
        .tempdir_in(parent)
        .map_err(|_| IO)?;
    let raw = folder.path().join("source");
    let mut output = tokio::fs::File::create(&raw).await.map_err(|_| IO)?;
    let header = receive(&device, &s, body, &mut output).await?;
    drop(output);
    let file = raw.with_extension(format(&header)?);
    std::fs::rename(raw, &file).map_err(|_| IO)?;
    let original = s.clone();
    let id = work(move || {
        let _permit = permit;
        if !original.path.is_dir() {
            original.store()?;
        }
        if !device.valid() || !original.valid() {
            return Err(StatusCode::GONE.into());
        }
        let (path, _) = Store::create_single_recording(folder.path(), &title, file, processing)
            .map_err(|_| INVALID)?;
        let access = original.project(path, true).map_err(|_| IO)?;
        // Finish registration even if the response socket disappeared during creation.
        let mut children = original.child.lock().unwrap();
        if !device.valid() || !original.valid() {
            return Err(StatusCode::UNAUTHORIZED.into());
        }
        let _ = folder.keep();
        let id = access.identity.clone();
        children.push(access.clone());
        reservation.commit(&id);
        tokio::spawn(run_speech(access, true));
        Ok(id)
    })
    .await?;
    Ok((StatusCode::OK, Json(json!({"id":id}))))
}

pub(super) async fn run_speech(new: Shared, mut prepare: bool) {
    loop {
        let worker = new.clone();
        let Ok(permit) = new.speech_slots.clone().acquire_owned().await else {
            return;
        };
        let result = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let run = || -> Result<()> {
                if crate::agent::identity(&worker.path).ok().as_ref() != Some(&worker.identity) {
                    return Err(Error::new("PROJECT_CHANGED", "工程已替换。"));
                }
                let store = Store::open(&worker.path)?;
                // Only a new upload needs an initial project-wide enqueue.
                if prepare {
                    store.speech_handoff_models()?;
                    store.speech_prepare()?;
                }
                store.speech_run_remote(&|save| {
                    let mut lease = worker.lease.lock().unwrap();
                    if !lease.available("desktop") {
                        return Err(Error::new("EDIT_BUSY", "其他设备正在编辑。"));
                    }
                    let value = save()?;
                    worker.changed.store(true, Ordering::Release);
                    Ok(value)
                })
            };
            match run() {
                Ok(()) => "done",
                Err(e) => e.code,
            }
        })
        .await
        .unwrap_or("SPEECH_WORKER");
        let mut state = new.speech.lock().unwrap();
        if *state != "pending" {
            *state = result;
            break;
        }
        prepare = false;
        *state = "running";
    }
}
pub(super) async fn progress(Extension(s): Extension<Shared>) -> Http<Json<Value>> {
    work(move || {
        // The first poll may overlap the speech worker creating its tables.
        let store = s.store()?;
        let mut jobs = store.speech_status();
        for delay in [25, 75, 150] {
            if !matches!(&jobs, Err(e) if e.code == "PROJECT_BUSY") {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(delay));
            jobs = store.speech_status();
        }
        let jobs = jobs?;
        let summary = jobs
            .into_iter()
            .map(|job| {
                let data = serde_json::to_value(job).map_err(|_| IO)?;
                let mut summary = json!({});
                for key in [
                    "assetId",
                    "stream",
                    "kind",
                    "done",
                    "queued",
                    "running",
                    "failed",
                    "paused",
                    "cancelled",
                    "review",
                    "runningKind",
                    "manualQueued",
                    "manualRunning",
                    "reviewed",
                    "issue",
                    "transcribePending",
                    "transcribedUs",
                    "transcriptionTotalUs",
                    "transcription",
                    "alignment",
                    "punctuation",
                    "emotions",
                ] {
                    if let Some(value) = data.get(key) {
                        summary[key] = value.clone();
                    }
                }
                Ok(summary)
            })
            .collect::<Http<Vec<_>>>()?;
        Ok(Json(
            json!({"state": match *s.speech.lock().unwrap() { "pending" => "running", state => state }, "jobs": summary}),
        ))
    })
    .await
}

#[test]
fn revocation_drops_tickets_and_interrupts_active_downloads() {
    use std::io::{Seek, Write};
    tauri::async_runtime::block_on(async {
        let dir = tempfile::tempdir().unwrap();
        let root = Access::new(dir.path().to_owned()).unwrap();
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(&[1; 32768]).unwrap();
        file.rewind().unwrap();
        *root.download.lock().unwrap() = Some(Download {
            file: tempfile::tempfile().unwrap(),
            device: devices::Device::new("").unwrap(),
            id: "unused".into(),
            created: Instant::now(),
        });
        let mut body = stream(file, root.clone(), devices::Device::new("").unwrap())
            .ok()
            .unwrap()
            .into_body();
        assert!(body.frame().await.unwrap().is_ok());
        root.revoke();
        assert!(root.download.lock().unwrap().is_none());
        assert!(body.frame().await.unwrap().is_err());
    });
}
