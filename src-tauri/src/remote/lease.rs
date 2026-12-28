use super::*;
use serde::Deserialize;

#[derive(Default)]
pub(super) struct Lease(Option<(String, Instant)>);

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Check,
    Take,
    Release,
}

impl Lease {
    fn update(&mut self, client: &str, action: Action) -> &'static str {
        if self
            .0
            .as_ref()
            .is_some_and(|(_, at)| at.elapsed().as_secs() >= 15)
        {
            self.0 = None;
        }
        let mine = self.0.as_ref().is_some_and(|(owner, _)| owner == client);
        match action {
            Action::Release if mine => self.0 = None,
            Action::Take => self.0 = Some((client.into(), Instant::now())),
            Action::Check if mine => self.0 = Some((client.into(), Instant::now())),
            _ => {}
        }
        match &self.0 {
            None => "free",
            Some((owner, _)) if owner == client => "mine",
            _ => "busy",
        }
    }
    pub(super) fn available(&mut self, client: &str) -> bool {
        self.update(client, Action::Check) != "busy"
    }
    pub(super) fn claim(&mut self, client: &str) -> bool {
        if !self.available(client) {
            return false;
        }
        self.update(client, Action::Take);
        true
    }
}
pub(super) fn client(headers: &HeaderMap) -> Http<String> {
    let id = headers
        .get("x-client")
        .and_then(|v| v.to_str().ok())
        .filter(|id| !id.is_empty() && id.len() <= 64)
        .ok_or(StatusCode::BAD_REQUEST)?;
    Ok(format!("web:{id}"))
}
pub(super) async fn web(
    Extension(s): Extension<Shared>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> Http<&'static str> {
    let id = client(&headers)?;
    Ok(s.lease.lock().unwrap().update(&id, action))
}

impl Sharing {
    fn project(&self, path: &std::path::Path) -> Option<Shared> {
        let root = self.0.lock().unwrap().server.as_ref()?.access.clone();
        root.select(&crate::agent::identity(path).ok()?).ok()
    }
    pub(crate) fn desktop_edit<T>(
        &self,
        path: &std::path::Path,
        run: impl FnOnce(bool) -> Result<T>,
    ) -> Result<T> {
        let Some(project) = self.project(path) else {
            return run(false);
        };
        let mut guard = project.lease.lock().unwrap();
        if !guard.available("desktop") {
            return Err(Error::new("EDIT_BUSY", "另一设备正在编辑，请先接管编辑。"));
        }
        let result = run(true)?;
        guard.claim("desktop");
        Ok(result)
    }
}
#[tauri::command]
pub fn remote_lease(
    state: tauri::State<'_, Sharing>,
    path: PathBuf,
    action: Action,
) -> &'static str {
    state
        .project(&path)
        .map_or("off", |p| p.lease.lock().unwrap().update("desktop", action))
}

#[test]
fn owner_expiry_and_stale_release() {
    let mut lease = Lease::default();
    assert!(lease.claim("desktop"));
    assert!(!lease.claim("phone"));
    assert_eq!(lease.update("phone", Action::Take), "mine");
    assert_eq!(lease.update("desktop", Action::Release), "busy");
    lease.0.as_mut().unwrap().1 -= std::time::Duration::from_secs(16);
    assert!(lease.claim("desktop"));
}
