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
        return Err(StatusCode::BAD_REQUEST.into());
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
        run(s.store()?, &path)?;
        let data = std::fs::read(path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        if compressed && let Some(encoded) = super::preview::encode(&data) {
            return Ok(([("content-type", "audio/ogg")], encoded).into_response());
        }
        Ok(([("content-type", "audio/wav")], data).into_response())
    })
    .await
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
    Extension(peer): Extension<Peer>,
    headers: HeaderMap,
    Json(input): Json<Value>,
) -> Http<Json<Value>> {
    let client = lease::client(&headers, &peer)?;
    let mut identity = format!("web:{input}");
    let req: Request = serde_json::from_value(input).map_err(|_| StatusCode::BAD_REQUEST)?;
    work(move || {
        let mut guard = s.lease.lock().unwrap();
        peer.check()?;
        let store = s.store()?;
        let revision = req.revision;
        let id = &req.operation_id;
        if matches!(req.action, Action::Undo | Action::Redo) {
            identity = Store::history_identity(revision, matches!(req.action, Action::Redo), true);
        }
        // Replaying a committed operation is a read, even after a takeover.
        if let Some(receipt) = store.manuscript_operation(id, Some(&identity))? {
            return Ok(Json(receipt));
        }
        if !guard.available(&client) {
            return Err(StatusCode::LOCKED.into());
        }
        let result = match req.action {
            Action::Delete { selection } => {
                let plan = store.prepare_precise_text_delete(selection)?;
                store.apply_remote_delete(plan, revision, id, &identity)?
            }
            Action::Command { command } => {
                store.timeline_remote_edit(revision, *command, id, &identity)?
            }
            Action::Undo | Action::Redo => {
                store.shared_history_once(revision, matches!(req.action, Action::Redo), id)?
            }
        };
        guard.claim(&client);
        s.changed.store(true, Ordering::Release);
        Ok(Json(result))
    })
    .await
}

pub(super) async fn snapshots(
    Extension(s): Extension<Shared>,
    Extension(peer): Extension<Peer>,
    headers: HeaderMap,
    Json(action): Json<crate::desktop::snapshot_commands::Action>,
) -> Http<Json<Value>> {
    use crate::desktop::snapshot_commands::{Action as Version, apply};
    let client = lease::client(&headers, &peer)?;
    work(move || {
        let mut lock = (!matches!(action, Version::List)).then(|| s.lease.lock().unwrap());
        peer.check()?;
        if lock.as_mut().is_some_and(|lease| !lease.available(&client)) {
            return Err(StatusCode::LOCKED.into());
        }
        let result = apply(&s.store()?, action)?;
        if let Some(mut lease) = lock {
            lease.claim(&client);
            s.changed.store(true, Ordering::Release);
        }
        Ok(Json(result))
    })
    .await
}

pub(super) async fn suggestions(
    Extension(s): Extension<Shared>,
    Extension(peer): Extension<Peer>,
    headers: HeaderMap,
    Json(input): Json<Value>,
) -> Http<Json<Value>> {
    let client = lease::client(&headers, &peer)?;
    work(move || {
        let store = s.store()?;
        match input["op"].as_str() {
            Some("list" | "preview" | "fine_status") => Ok(Json(store.suggestions(input, None)?)),
            Some("dismiss" | "apply" | "analyze" | "smooth" | "fine" | "fine_stop") => {
                let save: Option<Box<dyn FnOnce() -> crate::live::Result<Value> + '_>> =
                    if input["op"] == "analyze" || input["op"] == "fine" {
                        peer.check()?;
                        if !s.lease.lock().unwrap().available(&client) {
                            return Err(StatusCode::LOCKED.into());
                        }
                        if input["op"] == "fine" {
                            Some(Box::new(store.prepare_fine(input.clone())?))
                        } else {
                            Some(Box::new(store.prepare_analysis(input.clone())?))
                        }
                    } else {
                        None
                    };
                let mut guard = s.lease.lock().unwrap();
                peer.check()?;
                if !guard.available(&client) {
                    return Err(StatusCode::LOCKED.into());
                }
                let result = match save {
                    Some(save) => save()?,
                    None => store.suggestions(input, None)?,
                };
                guard.claim(&client);
                s.changed.store(true, Ordering::Release);
                Ok(Json(result))
            }
            _ => Err(StatusCode::BAD_REQUEST.into()),
        }
    })
    .await
}

#[derive(Deserialize)]
pub(super) struct Compare {
    input: Value,
    edited: bool,
}

pub(super) async fn compare(
    Extension(s): Extension<Shared>,
    Extension(peer): Extension<Peer>,
    Json(c): Json<Compare>,
) -> Http<axum::response::Response> {
    let permit = s
        .render
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| StatusCode::GONE)?;
    work(move || {
        let _permit = permit;
        peer.check()?;
        Ok((
            [("content-type", "audio/wav")],
            s.store()?.suggestion_audio(c.input, c.edited)?,
        )
            .into_response())
    })
    .await
}
