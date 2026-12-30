//! A desktop-authorized project library. Each invitation admits one browser session.
pub mod devices;
use devices::Peer;
mod edit;
mod error;
pub mod lease;
mod library;
mod preview;
mod read;
mod speech;
mod transfer;
mod tunnel;
mod upload_receipt;
use crate::live::{Error, Result, Store};
use axum::{
    Json, Router,
    extract::{Extension, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::Serialize;
use serde_json::Value;

use sha2::{Digest, Sha256};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

type Http<T> = std::result::Result<T, error::Failure>;
type Shared = Arc<Access>;
struct Access {
    path: PathBuf,
    identity: String,
    pin: String,
    probe: String,
    attempts: Mutex<(Instant, u32)>,
    devices: Mutex<devices::Registry>,
    paired: AtomicBool,

    active: Arc<AtomicBool>,
    child: Mutex<Vec<Shared>>,
    lease: Mutex<lease::Lease>,
    receipts: upload_receipt::Uploads,
    speech_slots: Arc<tokio::sync::Semaphore>,
    uploaded: bool,
    speech: Mutex<&'static str>,
    render: Arc<tokio::sync::Semaphore>,
    upload: Arc<tokio::sync::Semaphore>,
    download: Mutex<Option<transfer::Download>>,
    export: Arc<tokio::sync::Semaphore>,
    changed: Arc<AtomicBool>,
    start: Instant,
}
fn token() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(failure)?;
    Ok(hex(&bytes))
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn failure(e: impl std::fmt::Display) -> Error {
    Error::new("REMOTE_SERVICE", e.to_string())
}
impl Access {
    fn new(path: PathBuf) -> Result<Shared> {
        let pin = token()?;
        Ok(Arc::new(Self {
            identity: crate::agent::identity(&path)?,
            path,
            pin: pin.clone(),
            probe: token()?,
            attempts: Mutex::new((Instant::now(), 0)),
            devices: Mutex::new(devices::Registry::new(pin)),
            paired: false.into(),

            active: Arc::new(true.into()),
            child: Default::default(),
            lease: Default::default(),
            receipts: Default::default(),
            speech_slots: Arc::new(tokio::sync::Semaphore::new(2)),
            uploaded: false,
            speech: Mutex::new("idle"),
            render: Arc::new(tokio::sync::Semaphore::new(2)),
            upload: Arc::new(tokio::sync::Semaphore::new(2)),
            download: Default::default(),
            export: Arc::new(tokio::sync::Semaphore::new(1)),
            changed: Arc::new(false.into()),
            start: Instant::now(),
        }))
    }

    fn revoke(&self) {
        self.active.store(false, Ordering::Release);
        self.download.lock().unwrap().take();
    }
    fn valid(&self) -> bool {
        self.active.load(Ordering::Acquire)
            && remaining_seconds(
                self.paired.load(Ordering::Acquire),
                self.start.elapsed().as_secs(),
            ) > 0
    }
    fn store(&self) -> Http<Store> {
        if !self.valid() {
            return Err(StatusCode::UNAUTHORIZED.into());
        }
        if crate::agent::identity(&self.path).ok().as_ref() != Some(&self.identity) {
            return Err(StatusCode::GONE.into());
        }
        Ok(Store::open(&self.path)?)
    }
}
async fn pair(State(s): State<Shared>, headers: HeaderMap) -> Http<String> {
    if !s.valid() {
        return Err(StatusCode::UNAUTHORIZED.into());
    }
    let mut rate = s.attempts.lock().unwrap();
    if rate.0.elapsed().as_secs() >= 10 {
        *rate = (Instant::now(), 0);
    }
    let mut devices = s.devices.lock().unwrap();
    if !devices.accepts(&headers) {
        if rate.1 >= 10 {
            return Err(StatusCode::TOO_MANY_REQUESTS.into());
        }
        rate.1 += 1;
        return Err(StatusCode::UNAUTHORIZED.into());
    }
    let key = devices.redeem(&headers)?;
    s.paired.store(true, Ordering::Release);
    Ok(key)
}
async fn authorize(
    State(s): State<Shared>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Http<axum::response::Response> {
    if !s.valid() || !s.paired.load(Ordering::Acquire) {
        return Err(StatusCode::UNAUTHORIZED.into());
    }
    let key = req
        .headers()
        .get("x-hatecut")
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let peer = s
        .authenticate(key.to_str().unwrap_or_default())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    req.extensions_mut().insert(peer.clone());
    let selected = s.select(
        req.headers()
            .get("x-project")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default(),
    )?;
    req.extensions_mut().insert(selected);
    let response = next.run(req).await;
    peer.check()?;
    Ok(response)
}
async fn work<T: Send + 'static>(f: impl FnOnce() -> Http<T> + Send + 'static) -> Http<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}
async fn document(Extension(s): Extension<Shared>) -> Http<impl axum::response::IntoResponse> {
    work(move || {
        // Use the desktop serializer inside the blocking worker. Building a
        // Value and serializing it again could stall leases on the async runtime.
        let doc = s.store()?.timeline_document_json()?;
        Ok((
            [(axum::http::header::CONTENT_TYPE, "application/json")],
            doc,
        ))
    })
    .await
}
async fn secure(mut response: axum::response::Response) -> axum::response::Response {
    let headers = response.headers_mut();
    headers.insert("cache-control", "no-store".parse().unwrap());
    headers.insert("content-security-policy","default-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; media-src 'self' blob:".parse().unwrap());
    headers.insert("referrer-policy", "no-referrer".parse().unwrap());
    headers.insert("x-content-type-options", "nosniff".parse().unwrap());
    response
}
fn routes(s: Shared, quick: bool) -> Router {
    let probe = s.probe.clone();
    let public = if quick {
        Router::new().route("/.well-known/hatecut", get(move || async move { probe }))
    } else {
        Router::new()
    };
    Router::new()
        .route("/heartbeat", get(|| async { StatusCode::NO_CONTENT }))
        .route("/document", get(document))
        .route("/deleted", post(edit::deleted))
        .route("/preview", post(edit::preview))
        .route("/lease", post(lease::web))
        .route("/snapshots", post(edit::snapshots))
        .route("/suggestions", post(edit::suggestions))
        .route("/suggestion-audio", post(edit::compare))
        .route("/edit", post(edit::edit))
        .route("/projects", get(library::projects))
        .route("/source", post(read::source))
        .route("/read", post(read::read))
        .route("/join", post(edit::join))
        .route("/download", post(transfer::ticket))
        .route("/export", post(transfer::export))
        .route("/upload", post(transfer::upload))
        .route("/upload-status", post(upload_receipt::status))
        .route("/speech", post(speech::action))
        .route("/progress", get(transfer::progress))
        .route_layer(axum::middleware::from_fn_with_state(s.clone(), authorize))
        .route("/download/{id}", get(transfer::download))
        .merge(public)
        .route("/pair", post(pair))
        .route("/events", get(library::events))
        .fallback(get(web_asset))
        .layer(axum::middleware::map_response(secure))
        .with_state(s)
}
#[derive(Serialize, Clone)]
pub struct Link {
    url: String,
    fingerprint: String,
    qr: String,
    paired: bool,
    changed: bool,
    imported: Vec<PathBuf>,
}
// Extra local metadata is not part of podcastctl's public Link.
#[derive(Serialize)]
pub struct DesktopLink {
    #[serde(flatten)]
    link: Link,
    quick: bool,
    reconnecting: bool,
    remaining: u64,
    devices: Vec<devices::DeviceInfo>,
    invitation: u64,
    online: bool,
    path: PathBuf,
    projects: Vec<PathBuf>,
}

fn remaining_seconds(paired: bool, elapsed: u64) -> u64 {
    let lifetime: u64 = if paired { 43200 } else { 300 };
    lifetime.saturating_sub(elapsed)
}

pub struct Server {
    port: u16,
    tunnel: Option<tunnel::Tunnel>,
    expiry_task: Option<tokio::task::JoinHandle<()>>,
    home: bool,
    handle: axum_server::Handle<SocketAddr>,
    access: Shared,
    link: Link,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.access.revoke();
        if let Some(task) = self.expiry_task.take() {
            task.abort();
        }
        self.handle.shutdown();
    }
}
#[tauri::command]
pub fn remote_addresses() -> Result<Vec<Ipv4Addr>> {
    let mut addresses: Vec<_> = if_addrs::get_if_addrs()
        .map_err(failure)?
        .into_iter()
        .filter(|item| item.is_oper_up() && !item.is_p2p())
        .filter_map(|item| match item.ip() {
            IpAddr::V4(ip) if ip.is_private() => Some(ip),
            _ => None,
        })
        .collect();
    addresses.sort_by_key(|ip| (ip.octets()[0] != 192, *ip));
    addresses.dedup();
    Ok(addresses)
}

impl Server {
    pub async fn start(path: PathBuf, lan: bool) -> Result<Self> {
        if !path.is_file() {
            return Err(Error::new("REMOTE_PROJECT", "请选择工程文件"));
        }
        Self::bind(path, lan, None, false).await
    }
    async fn bind(
        path: PathBuf,
        lan: bool,
        address: Option<Ipv4Addr>,
        quick: bool,
    ) -> Result<Self> {
        if !path.is_dir() {
            Store::open(&path).map_err(|_| Error::new("REMOTE_PROJECT", "请先打开有效项目。"))?;
        }
        let access = Access::new(path)?;
        let ip = if lan {
            let options = remote_addresses()?;
            address
                .or_else(|| options.first().copied())
                .filter(|ip| options.contains(ip))
                .ok_or_else(|| failure("找不到有效局域网地址，请检查 Wi-Fi 或网线。"))?
        } else {
            std::net::Ipv4Addr::LOCALHOST
        };
        let listener =
            TcpListener::bind((ip, if lan || quick { 0 } else { 8765 })).map_err(failure)?;
        listener.set_nonblocking(true).map_err(failure)?;
        let addr = listener.local_addr().map_err(failure)?;
        let handle = axum_server::Handle::new();
        let service = routes(access.clone(), quick).into_make_service();
        let mut fingerprint = String::new();
        if lan {
            let generated =
                rcgen::generate_simple_self_signed(vec![ip.to_string()]).map_err(failure)?;
            let der = generated.cert.der().to_vec();
            fingerprint = hex(&Sha256::digest(&der));
            let tls = axum_server::tls_rustls::RustlsConfig::from_der(
                vec![der],
                generated.signing_key.serialize_der(),
            )
            .await
            .map_err(failure)?;
            let server = axum_server::from_tcp_rustls(listener, tls)
                .map_err(failure)?
                .handle(handle.clone());
            tokio::spawn(server.serve(service));
        } else {
            let server = axum_server::from_tcp(listener)
                .map_err(failure)?
                .handle(handle.clone());
            tokio::spawn(server.serve(service));
        }
        let url = format!(
            "{}://{addr}/#{}",
            if lan { "https" } else { "http" },
            access.pin
        );
        let qr = qr_code(&url)?;
        let weak = Arc::downgrade(&access);
        let expiry = handle.clone();
        let expiry_task = tokio::spawn(async move {
            while let Some(s) = weak.upgrade() {
                if !s.valid() {
                    s.revoke();
                    expiry.shutdown();
                    break;
                }
                let remaining = remaining_seconds(
                    s.paired.load(Ordering::Acquire),
                    s.start.elapsed().as_secs(),
                );
                drop(s);
                tokio::time::sleep(std::time::Duration::from_secs(remaining)).await;
            }
        });
        Ok(Self {
            port: addr.port(),
            tunnel: None,
            expiry_task: Some(expiry_task),
            home: access.path.is_dir(),
            handle,
            access,
            link: Link {
                url,
                fingerprint,
                qr,
                paired: false,
                changed: false,
                imported: vec![],
            },
        })
    }
    pub fn authorize_projects(&self, paths: Vec<PathBuf>) -> Result<()> {
        for path in paths {
            let project = self.access.project(path, false)?;
            let mut children = self.access.child.lock().unwrap();
            if project.identity != self.access.identity
                && !children
                    .iter()
                    .any(|item| item.identity == project.identity)
            {
                children.push(project);
            }
        }
        Ok(())
    }
    fn desktop_info(&self) -> DesktopLink {
        let link = self.info();
        let projects = self
            .access
            .child
            .lock()
            .unwrap()
            .iter()
            .filter(|p| !p.uploaded)
            .map(|p| p.path.clone())
            .collect();
        let (invitation, devices) = self.access.snapshots();
        DesktopLink {
            quick: self.tunnel.is_some(),
            reconnecting: self
                .tunnel
                .as_ref()
                .is_some_and(|t| t.reconnecting.load(Ordering::Acquire)),
            remaining: remaining_seconds(link.paired, self.access.start.elapsed().as_secs()),
            online: devices.iter().any(|d| d.online),
            invitation: invitation.min(remaining_seconds(
                link.paired,
                self.access.start.elapsed().as_secs(),
            )),
            devices,
            path: if self.home {
                PathBuf::new()
            } else {
                self.access.path.clone()
            },
            projects,
            link,
        }
    }
    pub fn info(&self) -> Link {
        Link {
            imported: self
                .access
                .child
                .lock()
                .unwrap()
                .iter()
                .filter(|item| item.uploaded)
                .map(|p| p.path.clone())
                .collect(),
            changed: self.access.changed.swap(false, Ordering::AcqRel),
            paired: self.access.paired.load(Ordering::Acquire),
            ..self.link.clone()
        }
    }
}
#[derive(Default, Clone)]
pub struct Sharing(Arc<Mutex<SharedState>>);
#[derive(Default)]
struct SharedState {
    server: Option<Server>,
    cancel: Arc<AtomicBool>,
}
impl SharedState {
    fn stop(&mut self) {
        self.cancel.store(true, Ordering::Release);
        self.server.take();
    }
}
impl Drop for SharedState {
    fn drop(&mut self) {
        self.stop();
    }
}
#[tauri::command]
pub async fn remote_start(
    path: PathBuf,
    lan: bool,
    tunnel: Option<String>,
    quick: Option<bool>,
    address: Option<Ipv4Addr>,
    projects: Option<Vec<PathBuf>>,
    state: tauri::State<'_, Sharing>,
) -> Result<DesktopLink> {
    let quick = quick.unwrap_or(false);
    if quick && (lan || tunnel.as_ref().is_some_and(|s| !s.is_empty())) {
        return Err(failure("请选择一种共享方式。"));
    }
    let origin = tunnel
        .as_deref()
        .filter(|s| !lan && !s.is_empty())
        .map(tunnel_origin)
        .transpose()?;
    let path = if path.as_os_str().is_empty() {
        let dir = crate::distribution::AppDirs::current()?
            .data
            .join("remote-projects");
        std::fs::create_dir_all(&dir).map_err(failure)?;
        dir
    } else {
        if !path.is_file() {
            return Err(failure("请选择工程文件"));
        }
        path
    };
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut shared = state.0.lock().unwrap();
        shared.cancel.store(true, Ordering::Release);
        shared.cancel = cancel.clone();
    }
    let projects = projects.unwrap_or_default();
    let mut server = if quick {
        Server::quick(path, projects, cancel.clone()).await?
    } else {
        let server = Server::bind(path, lan, address, false).await?;
        server.authorize_projects(projects)?;
        server
    };
    if let Some(base) = origin {
        server.link.url = format!("{}#{}", base, server.access.pin);
        server.link.qr = qr_code(&server.link.url)?;
    }
    let mut shared = state.0.lock().unwrap();
    if cancel.load(Ordering::Acquire) {
        return Err(failure("已取消共享。"));
    }
    let link = server.desktop_info();
    shared.server = Some(server);
    Ok(link)
}
#[tauri::command]
pub async fn remote_stop(state: tauri::State<'_, Sharing>) -> Result<()> {
    let tunnel = {
        let mut shared = state.0.lock().unwrap();
        let tunnel = shared
            .server
            .as_mut()
            .and_then(|server| server.tunnel.take());
        shared.stop();
        tunnel
    };
    if let Some(tunnel) = tunnel {
        tunnel.stop().await;
    }
    Ok(())
}
#[tauri::command]
pub fn remote_status(state: tauri::State<'_, Sharing>) -> Option<DesktopLink> {
    let mut lock = state.0.lock().unwrap();
    if lock
        .server
        .as_ref()
        .is_some_and(|server| !server.access.valid())
    {
        lock.server.take();
    }
    lock.server.as_ref().map(Server::desktop_info)
}
fn qr_code(url: &str) -> Result<String> {
    Ok(qrcode::QrCode::new(url.as_bytes())
        .map_err(failure)?
        .render::<qrcode::render::svg::Color>()
        .build())
}

fn tunnel_origin(value: &str) -> Result<String> {
    let url = tauri::Url::parse(value).map_err(failure)?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err(failure(
            "请填写已配置的 HTTPS 隧道根地址，不能带路径或账号。",
        ));
    }
    Ok(url.to_string())
}

async fn web_asset(
    uri: axum::http::Uri,
) -> std::result::Result<axum::response::Response, StatusCode> {
    use axum::response::IntoResponse;
    let (mime, bytes): (&str, &'static [u8]) =
        include!(concat!(env!("OUT_DIR"), "/remote_assets.rs"));
    Ok(([("content-type", mime)], bytes).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pairing_and_session_have_separate_deadlines() {
        assert_eq!(remaining_seconds(false, 299), 1);
        assert_eq!(remaining_seconds(false, 301), 0);
        assert_eq!(remaining_seconds(true, 300), 42900);
        assert_eq!(remaining_seconds(true, 43200), 0);
    }

    #[test]
    fn tunnel_accepts_only_https_origin() {
        for url in [
            "http://site.test",
            "https://user@site.test/",
            "https://site.test/#abc",
            "https://site.test/other",
            "https://site.test/?q",
        ] {
            assert!(tunnel_origin(url).is_err());
        }
        assert_eq!(
            tunnel_origin("https://site.test:1234").unwrap(),
            "https://site.test:1234/"
        );
    }
}
