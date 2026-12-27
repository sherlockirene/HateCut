use super::*;
use axum::response::IntoResponse;
use serde::Deserialize;
#[derive(Deserialize)]
pub(super) struct Window {
    revision: u64,
    start: u64,
    end: u64,
    #[serde(default)]
    compressed: bool,
}
pub(super) async fn preview(
    Extension(s): Extension<Shared>,
    Json(w): Json<Window>,
) -> Http<axum::response::Response> {
    if w.start >= w.end || w.end - w.start > 20_000_000 {
        return Err(StatusCode::BAD_REQUEST);
    }
    render(s, w.compressed, move |store, path| {
        store.timeline_render(w.revision, Some((w.start, w.end)), path)
    })
    .await
}

#[derive(Deserialize)]
pub(super) struct Deleted {
    revision: u64,
    input: crate::project::deleted_audio::DeletedAudition,
}
pub(super) async fn deleted(
    Extension(s): Extension<Shared>,
    Json(w): Json<Deleted>,
) -> Http<axum::response::Response> {
    render(s, false, move |store, path| {
        store.deleted_audition(w.revision, w.input, path)
    })
    .await
}
async fn render(
    s: Shared,
    compressed: bool,
    run: impl FnOnce(Store, &std::path::Path) -> Result<u64> + Send + 'static,
) -> Http<axum::response::Response> {
    let permit = s
        .render
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| StatusCode::GONE)?;
    work(move || {
        let _permit = permit;
        let dir = tempfile::tempdir().map_err(|_| StatusCode::INSUFFICIENT_STORAGE)?;
        let path = dir.path().join("preview.wav");
        run(s.store()?, &path).map_err(conflict)?;
        if compressed
            && let Ok(output) = crate::media::ffmpeg::run(
                "ffmpeg",
                &[
                    "-v".as_ref(),
                    "error".as_ref(),
                    "-nostdin".as_ref(),
                    "-i".as_ref(),
                    path.as_os_str(),
                    "-c:a".as_ref(),
                    "libopus".as_ref(),
                    "-b:a".as_ref(),
                    "96k".as_ref(),
                    "-f".as_ref(),
                    "ogg".as_ref(),
                    "pipe:1".as_ref(),
                ],
            )
            && !output.stdout.is_empty()
        {
            return Ok(([("content-type", "audio/ogg")], output.stdout).into_response());
        }
        let data = std::fs::read(path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        Ok(([("content-type", "audio/wav")], data).into_response())
    })
    .await
}
fn conflict(e: Error) -> StatusCode {
    match e.code {
        "ALIGNMENT_REQUIRED" => StatusCode::UNPROCESSABLE_ENTITY,
        _ => StatusCode::CONFLICT,
    }
}
#[derive(Deserialize)]
pub(super) struct Join {
    revision: u64,
    plan: crate::project::cut_audio::CutAudioPlan,
    range: crate::wave::Range,
}
pub(super) async fn join(
    Extension(s): Extension<Shared>,
    Json(w): Json<Join>,
) -> Http<axum::response::Response> {
    render(s, false, move |store, path| {
        store.cut_join_audition(w.revision, w.plan, w.range, path)
    })
    .await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Request {
    revision: u64,
    operation_id: String,
    #[serde(flatten)]
    action: Action,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Action {
    Delete {
        selection: Vec<crate::live::TextDeleteSlice>,
    },
    Command {
        command: Box<crate::timeline::EditCommand>,
    },
    Undo,
    Redo,
}

pub(super) async fn edit(
    Extension(s): Extension<Shared>,
    headers: HeaderMap,
    Json(input): Json<Value>,
) -> Http<Json<Value>> {
    let client = lease::client(&headers)?;
    let identity = format!("web:{input}");
    let req: Request = serde_json::from_value(input).map_err(|_| StatusCode::BAD_REQUEST)?;
    work(move || {
        let mut guard = s.lease.lock().unwrap();
        if !guard.claim(&client) {
            return Err(StatusCode::LOCKED);
        }
        let store = s.store()?;
        let revision = req.revision;
        let id = &req.operation_id;
        let result = match req.action {
            Action::Delete { selection } => {
                if let Some(receipt) = store
                    .manuscript_operation(id, Some(&identity))
                    .map_err(conflict)?
                {
                    return Ok(Json(receipt));
                }
                let plan = store
                    .prepare_precise_text_delete(selection)
                    .map_err(conflict)?;
                store
                    .apply_remote_delete(plan, revision, id, &identity)
                    .map_err(conflict)?
            }
            Action::Command { command } => {
                if let Some(receipt) = store
                    .manuscript_operation(id, Some(&identity))
                    .map_err(conflict)?
                {
                    return Ok(Json(receipt));
                }
                store
                    .timeline_remote_edit(revision, *command, id, &identity)
                    .map_err(conflict)?
            }
            Action::Undo | Action::Redo => store
                .manuscript_history_once(revision, matches!(req.action, Action::Redo), true, id)
                .map_err(conflict)?,
        };
        s.changed.store(true, Ordering::Release);
        Ok(Json(result))
    })
    .await
}
