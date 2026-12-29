use super::*;
use axum::extract::ws::{Message, WebSocketUpgrade};
use serde_json::json;

impl Access {
    pub(super) fn project(&self, path: PathBuf, uploaded: bool) -> Result<Shared> {
        let identity = crate::agent::identity(&path)?;
        Store::open(&path)?;
        Ok(Arc::new(Access {
            path,
            identity,
            devices: Default::default(),
            pin: String::new(),
            probe: String::new(),
            attempts: Mutex::new((Instant::now(), 0)),
            paired: true.into(),

            active: self.active.clone(),
            start: self.start,
            changed: self.changed.clone(),
            render: self.render.clone(),
            upload: self.upload.clone(),
            download: Default::default(),
            export: self.export.clone(),
            child: Default::default(),
            lease: Default::default(),
            receipts: Default::default(),
            speech_slots: self.speech_slots.clone(),
            uploaded,
            speech: Mutex::new(if uploaded { "running" } else { "idle" }),
        }))
    }
    pub(super) fn select(self: &Shared, id: &str) -> Http<Shared> {
        if !self.valid() || !self.paired.load(Ordering::Acquire) {
            return Err(StatusCode::UNAUTHORIZED.into());
        }
        if id.is_empty() || id == self.identity {
            return Ok(self.clone());
        }
        self.child
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.identity == id)
            .cloned()
            .ok_or(StatusCode::FORBIDDEN.into())
    }
}
pub(super) async fn projects(State(root): State<Shared>) -> Json<Value> {
    let children = root.child.lock().unwrap();
    Json(Value::Array(
        std::iter::once(&root)
            .chain(children.iter())
            .filter(|p| p.path.is_file())
            .map(|p| {
                let name = p.path.file_stem().unwrap_or_default().to_string_lossy();
                let updated = p
                    .path
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis())
                    .unwrap_or_default();
                json!({"name":name,"id":p.identity,"updated":updated})
            })
            .collect(),
    ))
}

pub(super) async fn events(
    State(root): State<Shared>,
    ws: WebSocketUpgrade,
) -> axum::response::Response {
    ws.max_message_size(1024)
        .on_upgrade(move |mut socket| async move {
            let Ok(Some(Ok(Message::Text(text)))) =
                tokio::time::timeout(std::time::Duration::from_secs(5), socket.recv()).await
            else {
                return;
            };
            let Ok(login) = serde_json::from_str::<Value>(&text) else {
                return;
            };
            let Some(peer) = root.authenticate(login["session"].as_str().unwrap_or_default())
            else {
                return;
            };
            let Ok(project) = root.select(login["path"].as_str().unwrap_or_default()) else {
                return;
            };

            let mut known = None;
            let mut heartbeat = 0;
            while project.valid() && peer.valid() {
                let p = project.clone();
                let Ok(change) = work(move || {
                    let store = p.store()?;
                    let result = match known {
                        Some(change) => store.since(change),
                        None => store.snapshot().map(Some),
                    };
                    Ok(result.map_err(|_| StatusCode::GONE)?.map(|v| v.change))
                })
                .await
                else {
                    break;
                };
                if !peer.valid() {
                    break;
                }
                heartbeat += 1;
                if change.is_some() || heartbeat >= 15 {
                    known = change.or(known);
                    heartbeat = 0;
                    if socket
                        .send(Message::Text(json!({"change":known}).to_string().into()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                if let Ok(message) =
                    tokio::time::timeout(std::time::Duration::from_millis(900), socket.recv()).await
                {
                    match message {
                        Some(Ok(Message::Pong(_))) => peer.touch(),
                        _ => break,
                    }
                }
            }
        })
}
