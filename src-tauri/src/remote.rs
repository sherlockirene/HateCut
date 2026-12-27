//! One project per listener. Only a single browser can redeem a link.
mod edit;
mod transfer;
use crate::live::{Error, Result, Store};
use axum::{
    Json, Router,
    extract::{Extension, State},
    http::{HeaderMap, StatusCode},
    response::Html,
    routing::{get, post},
};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    net::{SocketAddr, TcpListener, UdpSocket},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

type Http<T> = std::result::Result<T, StatusCode>;
type Shared = Arc<Access>;
struct Access {
    path: PathBuf,
    identity: String,
    pin: String,
    key: String,
    paired: AtomicBool,
    active: Arc<AtomicBool>,
    child: tokio::sync::Mutex<Option<Shared>>,
    uploaded: bool,
    speech: Mutex<&'static str>,
    export: Arc<tokio::sync::Semaphore>,
    changed: AtomicBool,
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
    fn valid(&self) -> bool {
        self.active.load(Ordering::Acquire) && self.start.elapsed().as_secs() < 43200
    }
    fn store(&self) -> Http<Store> {
        if !self.valid() || crate::agent::identity(&self.path).ok().as_ref() != Some(&self.identity)
        {
            return Err(StatusCode::GONE);
        }
        Store::open(&self.path).map_err(|_| StatusCode::GONE)
    }
}
async fn pair(State(s): State<Shared>, headers: HeaderMap) -> Http<String> {
    if !s.valid()
        || s.start.elapsed().as_secs() > 300
        || headers.get("x-hatecut").is_none_or(|v| v != s.pin.as_str())
        || s.paired.swap(true, Ordering::AcqRel)
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(s.key.clone())
}
async fn authorize(
    State(s): State<Shared>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Http<axum::response::Response> {
    if !s.valid() || !s.paired.load(Ordering::Acquire) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let key = req
        .headers()
        .get("x-hatecut")
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let selected = if key == s.key.as_str() {
        s.clone()
    } else {
        s.child
            .lock()
            .await
            .as_ref()
            .filter(|child| key == child.key.as_str())
            .cloned()
            .ok_or(StatusCode::UNAUTHORIZED)?
    };
    req.extensions_mut().insert(selected);
    Ok(next.run(req).await)
}
async fn work<T: Send + 'static>(f: impl FnOnce() -> Http<T> + Send + 'static) -> Http<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}
async fn document(Extension(s): Extension<Shared>) -> Http<Json<Value>> {
    work(move || {
        let mut doc = s
            .store()?
            .timeline_document()
            .map_err(|_| StatusCode::CONFLICT)?;
        doc.as_object_mut().unwrap().remove("marks");
        Ok(Json(doc))
    })
    .await
}
async fn secure(mut response: axum::response::Response) -> axum::response::Response {
    let headers = response.headers_mut();
    headers.insert("cache-control", "no-store".parse().unwrap());
    headers.insert("content-security-policy","default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; media-src 'self' blob:".parse().unwrap());
    headers.insert("referrer-policy", "no-referrer".parse().unwrap());
    headers.insert("x-content-type-options", "nosniff".parse().unwrap());
    response
}
fn routes(s: Shared) -> Router {
    Router::new()
        .route("/document", get(document))
        .route("/preview", post(edit::preview))
        .route("/edit", post(edit::edit))
        .route("/changed", post(edit::changed))
        .route("/export", post(transfer::export))
        .route("/upload", post(transfer::upload))
        .route("/progress", get(transfer::progress))
        .route_layer(axum::middleware::from_fn_with_state(s.clone(), authorize))
        .route("/pair", post(pair))
        .route(
            "/editor.css",
            get(|| async {
                (
                    [("content-type", "text/css")],
                    include_str!("remote/editor.css"),
                )
            }),
        )
        .route(
            "/",
            get(|| async { Html(include_str!("remote/index.html")) }),
        )
        .route(
            "/editor.js",
            get(|| async {
                (
                    [("content-type", "text/javascript")],
                    include_str!("remote/editor.js"),
                )
            }),
        )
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
    imported: Option<PathBuf>,
}
pub struct Server {
    handle: axum_server::Handle<SocketAddr>,
    access: Shared,
    link: Link,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.access.active.store(false, Ordering::Release);
        self.handle.shutdown();
    }
}
impl Server {
    pub async fn start(path: PathBuf, lan: bool) -> Result<Self> {
        Store::open(&path).map_err(|_| Error::new("REMOTE_PROJECT", "请先打开有效项目。"))?;
        let access = Arc::new(Access {
            identity: crate::agent::identity(&path)?,
            path,
            pin: token()?,
            key: token()?,
            paired: false.into(),
            active: Arc::new(true.into()),
            child: Default::default(),
            uploaded: false,
            speech: Mutex::new("idle"),
            export: Arc::new(tokio::sync::Semaphore::new(1)),
            changed: false.into(),
            start: Instant::now(),
        });
        let ip = if lan {
            let socket = UdpSocket::bind("0.0.0.0:0").map_err(failure)?;
            socket.connect("192.0.2.1:80").map_err(failure)?;
            let std::net::IpAddr::V4(ip) = socket.local_addr().map_err(failure)?.ip() else {
                return Err(failure("需要 IPv4"));
            };
            if !ip.is_private() {
                return Err(failure("请选择私有局域网"));
            }
            ip
        } else {
            std::net::Ipv4Addr::LOCALHOST
        };
        let listener = TcpListener::bind((ip, if lan { 0 } else { 8765 })).map_err(failure)?;
        listener.set_nonblocking(true).map_err(failure)?;
        let addr = listener.local_addr().map_err(failure)?;
        let handle = axum_server::Handle::new();
        let service = routes(access.clone()).into_make_service();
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
        let qr = qrcode::QrCode::new(url.as_bytes())
            .map_err(failure)?
            .render::<qrcode::render::svg::Color>()
            .build();
        Ok(Self {
            handle,
            access,
            link: Link {
                url,
                fingerprint,
                qr,
                paired: false,
                changed: false,
                imported: None,
            },
        })
    }
    pub fn info(&self) -> Link {
        Link {
            imported: self
                .access
                .child
                .try_lock()
                .ok()
                .and_then(|c| c.as_ref().map(|v| v.path.clone())),
            changed: self.access.changed.swap(false, Ordering::AcqRel),
            paired: self.access.paired.load(Ordering::Acquire),
            ..self.link.clone()
        }
    }
}
#[derive(Default)]
pub struct Sharing(Mutex<Option<Server>>);
#[tauri::command]
pub async fn remote_start(
    path: PathBuf,
    lan: bool,
    state: tauri::State<'_, Sharing>,
) -> Result<Link> {
    let server = Server::start(path, lan).await?;
    let link = server.info();
    *state.0.lock().unwrap() = Some(server);
    Ok(link)
}
#[tauri::command]
pub fn remote_stop(state: tauri::State<'_, Sharing>) {
    state.0.lock().unwrap().take();
}
#[tauri::command]
pub fn remote_status(state: tauri::State<'_, Sharing>) -> Option<Link> {
    state.0.lock().unwrap().as_ref().map(Server::info)
}
