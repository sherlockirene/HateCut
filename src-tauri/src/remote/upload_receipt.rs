use super::*;
use serde_json::json;
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Uploads(Mutex<HashMap<String, Entry>>);
struct Entry {
    name: String,
    size: Option<u64>,
    processing: Option<Value>,
    project: Option<String>,
}

pub(super) struct Reservation {
    owner: Shared,
    id: String,
}

impl Drop for Reservation {
    fn drop(&mut self) {
        let mut slots = self.owner.receipts.0.lock().unwrap();
        if slots
            .get(&self.id)
            .is_some_and(|slot| slot.project.is_none())
        {
            slots.remove(&self.id);
        }
    }
}

impl Reservation {
    pub(super) fn commit(&self, project: &str) {
        if let Some(slot) = self.owner.receipts.0.lock().unwrap().get_mut(&self.id) {
            slot.project = Some(project.to_owned());
        }
    }
}

pub(super) enum Outcome {
    Start(Reservation),
    Pending,
    Done(String),
}

pub(super) fn reserve(
    owner: &Shared,
    headers: &HeaderMap,
    device: &str,
    processing: Option<&Value>,
) -> Http<Outcome> {
    let id = match headers.get("x-upload-id") {
        None => token()?,
        Some(raw) => raw
            .to_str()
            .ok()
            .filter(|id| {
                !id.is_empty()
                    && id.len() <= 64
                    && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
            .ok_or(StatusCode::BAD_REQUEST)?
            .to_string(),
    };
    let id = format!("{device}:{id}");
    let name = headers
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let size = headers
        .get("content-length")
        .and_then(|v| v.to_str().ok()?.parse::<u64>().ok());
    let mut slots = owner.receipts.0.lock().unwrap();
    if let Some(entry) = slots.get(&id) {
        if entry.name != name || entry.size != size || entry.processing.as_ref() != processing {
            return Err(Error::new("OPERATION_ID_CONFLICT", "上传内容不匹配").into());
        }
        return Ok(match &entry.project {
            Some(project) => Outcome::Done(project.clone()),
            None => Outcome::Pending,
        });
    }
    slots.insert(
        id.clone(),
        Entry {
            name: name.to_owned(),
            size,
            processing: processing.cloned(),
            project: None,
        },
    );
    Ok(Outcome::Start(Reservation {
        owner: owner.clone(),
        id,
    }))
}

pub(super) async fn status(
    Extension(peer): Extension<Peer>,
    State(owner): State<Shared>,
    Json(id): Json<String>,
) -> Json<Value> {
    let slots = owner.receipts.0.lock().unwrap();
    Json(match slots.get(&format!("{}:{id}", peer.id)) {
        Some(Entry {
            project: Some(project),
            ..
        }) => json!({"state":"done","id":project}),
        Some(_) => json!({"state":"pending"}),
        None => json!({"state":"missing"}),
    })
}
