use super::*;
use crate::desktop::speech_commands::{Action, apply_action};

fn redact(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for key in ["error", "reason"] {
                map.remove(key);
            }
            map.values_mut().for_each(redact);
        }
        Value::Array(items) => items.iter_mut().for_each(redact),
        _ => {}
    }
}

pub(super) async fn action(
    Extension(s): Extension<Shared>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> Http<Json<Value>> {
    let client = lease::client(&headers)?;
    let write = match &action {
        Action::Cues | Action::ReviewDetail { .. } | Action::Issues { limit: 1..=100, .. } => false,
        Action::ResolveReview { .. }
        | Action::Pause { .. }
        | Action::Resume { .. }
        | Action::RepairReview { .. }
        | Action::RetryFailed { .. }
        | Action::RetryCues { .. }
        | Action::Enqueue { .. }
        | Action::Annotate { .. }
        | Action::Punctuate { .. } => true,
        _ => return Err(StatusCode::BAD_REQUEST.into()),
    };
    work(move || {
        let mut lease = write.then(|| s.lease.lock().unwrap());
        if lease.as_mut().is_some_and(|lock| !lock.available(&client)) {
            return Err(StatusCode::LOCKED.into());
        }
        let wake = write && !matches!(action, Action::Pause { .. });
        let mut result = apply_action(&s.store()?, &s.path, action)?;
        redact(&mut result);
        if let Some(mut lock) = lease {
            lock.claim(&client);
            s.changed.store(true, Ordering::Release);
            if wake {
                let mut state = s.speech.lock().unwrap();
                if matches!(*state, "running" | "pending") {
                    *state = "pending";
                } else {
                    *state = "running";
                    tokio::spawn(transfer::run_speech(s.clone(), false));
                }
            }
        }
        Ok(Json(result))
    })
    .await
}

#[test]
fn redact_nested_worker_messages_preserving_cue_identity() {
    use serde_json::json;
    let mut value = json!([{"error":"local path","targets":[{"cueId":"abc","reason":"private"}]}]);
    redact(&mut value);
    assert_eq!(value, json!([{"targets":[{"cueId":"abc"}]}]));
}
