use crate::live::{Error, Result, Store};
use crate::project::speech_jobs::{SpeechEvent, review::ReviewRequest};
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;
use tauri::ipc::Channel;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Action {
    Plan,
    Status,
    Timings,
    Models,
    Cues,
    Issues {
        asset_id: String,
        stream: usize,
        stage: String,
        state: String,
        offset: u64,
        limit: u64,
    },
    ReviewDetail {
        chunk_id: i64,
        cue_id: Option<String>,
    },
    ResolveReview {
        request: ReviewRequest,
    },
    Prepare,
    Editor {
        active: bool,
    },
    Budget {
        busy: bool,
    },
    Enqueue {
        asset_id: String,
        stream: usize,
    },
    Align {
        asset_id: String,
        stream: usize,
    },
    Annotate {
        asset_id: String,
        stream: usize,
    },
    Punctuate {
        asset_id: String,
        stream: usize,
    },
    Focus {
        asset_id: String,
        stream: usize,
        at_us: u64,
    },
    Cancel {
        asset_id: String,
        stream: usize,
    },
    Pause {
        asset_id: String,
        stream: usize,
    },
    Resume {
        asset_id: String,
        stream: usize,
    },
    RepairReview {
        asset_id: String,
        stream: usize,
        stage: Option<String>,
    },
    RetryFailed {
        asset_id: String,
        stream: usize,
    },
    RetryCues {
        asset_id: String,
        stream: usize,
        cue_ids: Vec<String>,
    },
}

impl Action {
    pub(crate) fn needs_edit_lease(&self) -> bool {
        matches!(
            self,
            Self::ResolveReview { .. }
                | Self::Pause { .. }
                | Self::Cancel { .. }
                | Self::Resume { .. }
                | Self::RepairReview { .. }
                | Self::RetryFailed { .. }
                | Self::RetryCues { .. }
                | Self::Enqueue { .. }
                | Self::Align { .. }
                | Self::Annotate { .. }
                | Self::Punctuate { .. }
        )
    }
}

pub(crate) fn desktop_action(
    sharing: &crate::remote::Sharing,
    path: &std::path::Path,
    action: Action,
) -> Result<Value> {
    // Component preflight is also used before a project has a path.
    if matches!(action, Action::Models) {
        return Store::speech_models();
    }
    // Listing recents must never trigger migration of an unopened older project.
    if matches!(action, Action::Plan) {
        return Store::peek_processing(path);
    }
    let write = action.needs_edit_lease();
    let run = || apply_action(&Store::open(path)?, path, action);
    if write {
        sharing.desktop_edit(path, |_| run())
    } else {
        run()
    }
}

#[tauri::command]
pub async fn speech_action(
    sharing: tauri::State<'_, crate::remote::Sharing>,
    path: PathBuf,
    action: Action,
) -> Result<Value> {
    let sharing = sharing.inner().clone();
    tauri::async_runtime::spawn_blocking(move || desktop_action(&sharing, &path, action))
        .await
        .map_err(|error| Error::new("SPEECH_WORKER", error.to_string()))?
}

pub(crate) fn apply_action(store: &Store, path: &std::path::Path, action: Action) -> Result<Value> {
    match action {
        Action::Models => return Store::speech_models(),
        Action::Plan => return store.processing_status(),
        Action::Status => {}
        Action::Timings => return Ok(crate::speech::timing::snapshot(path)),
        Action::Cues => return Ok(serde_json::to_value(store.speech_cues()?)?),
        Action::Issues {
            asset_id,
            stream,
            stage,
            state,
            offset,
            limit,
        } => {
            return Ok(serde_json::to_value(store.speech_issues(
                &asset_id, stream, &stage, &state, offset, limit,
            )?)?);
        }
        Action::ReviewDetail { chunk_id, cue_id } => {
            return Ok(serde_json::to_value(
                store.speech_review_detail(chunk_id, cue_id.as_deref())?,
            )?);
        }
        Action::ResolveReview { request } => {
            store.speech_resolve_review(request)?;
            return Ok(Value::Null);
        }
        Action::Prepare => store.speech_prepare()?,
        Action::Editor { active } => {
            store.speech_editor_active(active)?;
            return Ok(Value::Null);
        }
        Action::Budget { busy } => {
            store.speech_playback_busy(busy)?;
            return Ok(Value::Null);
        }
        Action::Enqueue { asset_id, stream } => store.speech_enqueue(&asset_id, stream)?,
        Action::Align { asset_id, stream } => store.speech_align(&asset_id, stream)?,
        Action::Annotate { asset_id, stream } => store.speech_annotate(&asset_id, stream)?,
        Action::Punctuate { asset_id, stream } => store.speech_punctuate(&asset_id, stream)?,
        Action::Focus {
            asset_id,
            stream,
            at_us,
        } => {
            store.speech_focus(&asset_id, stream, at_us)?;
            return Ok(Value::Null);
        }
        Action::Cancel { asset_id, stream } => store.speech_cancel(&asset_id, stream)?,
        Action::Pause { asset_id, stream } => store.speech_pause(&asset_id, stream)?,
        Action::Resume { asset_id, stream } => store.speech_resume(&asset_id, stream)?,
        Action::RepairReview {
            asset_id,
            stream,
            stage,
        } => {
            return Ok(serde_json::to_value(store.speech_repair_review(
                &asset_id,
                stream,
                stage.as_deref(),
            )?)?);
        }
        Action::RetryFailed { asset_id, stream } => store.speech_retry_failed(&asset_id, stream)?,
        Action::RetryCues {
            asset_id,
            stream,
            cue_ids,
        } => store.speech_retry_cues(&asset_id, stream, &cue_ids)?,
    }
    Ok(serde_json::to_value(store.speech_status()?)?)
}

#[tauri::command]
pub(crate) async fn speech_run(
    window: tauri::Window,
    sharing: tauri::State<'_, crate::remote::Sharing>,
    path: PathBuf,
    session: u64,
    speech_events: Channel<SpeechEvent>,
) -> Result<()> {
    let sharing = sharing.inner().clone();
    let work = crate::project::background::acquire(&path, window.label(), session)?;
    tauri::async_runtime::spawn_blocking(move || {
        let journal = work.clone();
        Store::open(&path)?.speech_run_guarded(
            &work,
            Some(&|save| {
                if work.stopped() {
                    return Err(Error::new("FINE_STOPPED", "处理已停止。"));
                }
                sharing.desktop_edit(&path, |_| save())
            }),
            move |event| {
                let event = match event {
                    SpeechEvent::AlignmentSaved { change, revision } => {
                        SpeechEvent::TranscriptSaved { change, revision }
                    }
                    other => other,
                };
                if let SpeechEvent::TranscriptSaved { change, .. } = &event {
                    journal.published(*change);
                }
                let _ = speech_events.send(event);
            },
        )
    })
    .await
    .map_err(|error| Error::new("SPEECH_WORKER", error.to_string()))?
}

#[cfg(test)]
mod timing_tests {
    use super::*;

    #[test]
    fn task_timing_is_available_before_any_job_without_developer_capture() {
        let t = tempfile::tempdir().unwrap();
        let path = t.path().join("empty.podedit");
        Store::create_empty(&path).unwrap();
        let action = serde_json::from_value(serde_json::json!({"op":"timings"})).unwrap();
        let timing = desktop_action(&crate::remote::Sharing::default(), &path, action).unwrap();
        assert_eq!(timing["state"], "idle");
        assert_eq!(timing["elapsedMs"], 0);
    }
}
