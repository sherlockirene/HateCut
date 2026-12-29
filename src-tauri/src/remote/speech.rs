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
    Extension(peer): Extension<Peer>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> Http<Json<Value>> {
    let client = lease::client(&headers, &peer)?;
    let write = match &action {
        Action::Plan
        | Action::Cues
        | Action::ReviewDetail { .. }
        | Action::Issues { limit: 1..=100, .. } => false,
        op if op.needs_edit_lease() => true,
        _ => return Err(StatusCode::BAD_REQUEST.into()),
    };
    work(move || {
        let mut lease = write.then(|| s.lease.lock().unwrap());
        peer.check()?;
        if lease.as_mut().is_some_and(|lock| !lock.available(&client)) {
            return Err(StatusCode::LOCKED.into());
        }
        let wake = write && !matches!(action, Action::Pause { .. } | Action::Cancel { .. });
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

#[test]
fn desktop_speech_respects_phone_lease_but_can_still_read() {
    use crate::desktop::speech_commands::desktop_action;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("shared.podedit");
    Store::create_empty(&path).unwrap();
    let access = Access::new(path.clone()).unwrap();
    access.paired.store(true, Ordering::Release);
    assert!(access.lease.lock().unwrap().claim("web:phone"));
    let sharing = Sharing::default();
    sharing.0.lock().unwrap().server = Some(Server {
        port: 0,
        tunnel: None,
        expiry_task: None,
        home: false,
        access: access.clone(),
        handle: axum_server::Handle::new(),
        link: Link {
            url: String::new(),
            qr: String::new(),
            fingerprint: String::new(),
            paired: true,
            changed: false,
            imported: vec![],
        },
    });
    assert!(desktop_action(&sharing, &path, Action::Cues).is_ok());
    let pause = || Action::Pause {
        asset_id: "missing".into(),
        stream: 0,
    };
    assert_eq!(
        desktop_action(&sharing, &path, pause()).unwrap_err().code,
        "EDIT_BUSY"
    );
    sharing.0.lock().unwrap().stop();
    assert!(!access.valid());
    assert_ne!(
        desktop_action(&sharing, &path, pause()).unwrap_err().code,
        "EDIT_BUSY"
    );
}
