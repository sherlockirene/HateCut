use super::*;
use axum::response::IntoResponse;
use serde::Deserialize;
#[derive(Deserialize)]
pub(super) struct Window {
    revision: u64,
    start: u64,
    end: u64,
}
pub(super) async fn preview(
    Extension(s): Extension<Shared>,
    Json(w): Json<Window>,
) -> Http<axum::response::Response> {
    if w.start >= w.end || w.end - w.start > 20_000_000 {
        return Err(StatusCode::BAD_REQUEST);
    }
    render(s, move |store, path| {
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
    render(s, move |store, path| {
        store.deleted_audition(w.revision, w.input, path)
    })
    .await
}
async fn render(
    s: Shared,
    run: impl FnOnce(Store, &std::path::Path) -> Result<u64> + Send + 'static,
) -> Http<axum::response::Response> {
    work(move || {
        let dir = tempfile::tempdir().map_err(|_| StatusCode::INSUFFICIENT_STORAGE)?;
        let path = dir.path().join("preview.wav");
        run(s.store()?, &path).map_err(conflict)?;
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
pub(super) struct Request {
    revision: u64,
    #[serde(flatten)]
    action: Action,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Action {
    Delete {
        selection: Vec<crate::live::TextDeleteSlice>,
    },
    Restore {
        id: String,
    },
    Undo,
    Redo,
}
pub(super) async fn edit(
    Extension(s): Extension<Shared>,
    Json(req): Json<Request>,
) -> Http<Json<bool>> {
    work(move || {
        let store = s.store()?;
        let revision = req.revision;
        let id = token().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        match req.action {
            Action::Delete { selection } => {
                if store.snapshot().map_err(conflict)?.revision != revision {
                    return Err(StatusCode::CONFLICT);
                }
                let plan = store
                    .prepare_precise_text_delete(selection)
                    .map_err(conflict)?;
                store
                    .apply_remote_delete(plan, revision)
                    .map_err(conflict)?;
            }
            Action::Restore { id } => {
                store
                    .timeline_desktop_edit(
                        revision,
                        crate::timeline::EditCommand::RestoreDelete {
                            delete_id: id,
                            selection: None,
                        },
                    )
                    .map_err(conflict)?;
            }
            Action::Undo | Action::Redo => {
                store
                    .manuscript_history_once(
                        revision,
                        matches!(req.action, Action::Redo),
                        true,
                        &id,
                    )
                    .map_err(conflict)?;
            }
        }
        s.changed.store(true, Ordering::Release);
        Ok(Json(true))
    })
    .await
}
pub(super) async fn changed(
    Extension(s): Extension<Shared>,
    Json(after): Json<u64>,
) -> Http<Json<bool>> {
    work(move || Ok(Json(s.store()?.since(after).map_err(conflict)?.is_some()))).await
}
