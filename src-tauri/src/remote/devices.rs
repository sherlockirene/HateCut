use super::*;
use std::sync::atomic::AtomicU64;

pub(super) type Peer = Arc<Device>;
pub(super) struct Device {
    pub id: String,
    key: String,
    name: String,
    since: Instant,
    last: AtomicU64,
    active: AtomicBool,
}
impl Device {
    pub fn new(agent: &str) -> Result<Peer> {
        let platform = [
            ("iPhone", "iPhone"),
            ("iPad", "iPad"),
            ("Android", "Android"),
            ("Windows", "Windows"),
            ("Macintosh", "Mac"),
            ("Linux", "Linux"),
        ]
        .into_iter()
        .find(|(s, _)| agent.contains(s))
        .map_or("设备", |(_, v)| v);
        let browser = [
            ("Edg", "Edge"),
            ("Firefox/", "Firefox"),
            ("FxiOS/", "Firefox"),
            ("CriOS/", "Chrome"),
            ("Chrome/", "Chrome"),
            ("Safari/", "Safari"),
        ]
        .into_iter()
        .find(|(s, _)| agent.contains(s))
        .map_or("浏览器", |(_, v)| v);
        Ok(Arc::new(Self {
            id: token()?,
            key: token()?,
            name: format!("{platform} · {browser}"),
            since: Instant::now(),
            last: 0.into(),
            active: true.into(),
        }))
    }
    pub fn valid(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }
    pub fn touch(&self) {
        self.last
            .store(self.since.elapsed().as_secs(), Ordering::Relaxed);
    }
    pub fn check(&self) -> Http<()> {
        if self.valid() {
            Ok(())
        } else {
            Err(StatusCode::UNAUTHORIZED.into())
        }
    }
}
#[derive(Default)]
pub(super) struct Registry {
    peers: Vec<Peer>,
    pending: Option<(String, Instant)>,
}
impl Registry {
    pub fn new(pin: String) -> Self {
        Self {
            pending: Some((pin, Instant::now())),
            ..Default::default()
        }
    }
    pub fn remaining(&self) -> u64 {
        self.pending
            .as_ref()
            .map_or(0, |(_, t)| remaining_seconds(false, t.elapsed().as_secs()))
    }
    pub fn redeem(&mut self, headers: &HeaderMap) -> Http<String> {
        let device = Device::new(
            headers
                .get("user-agent")
                .and_then(|s| s.to_str().ok())
                .unwrap_or_default(),
        )?;
        self.pending = None;
        let key = device.key.clone();
        self.peers.push(device);
        Ok(key)
    }
    pub fn accepts(&self, headers: &HeaderMap) -> bool {
        self.remaining() > 0
            && self
                .pending
                .as_ref()
                .is_some_and(|(pin, _)| headers.get("x-hatecut").is_some_and(|s| s == pin.as_str()))
    }
}
impl Access {
    pub(super) fn authenticate(&self, key: &str) -> Option<Peer> {
        let d = self
            .devices
            .lock()
            .unwrap()
            .peers
            .iter()
            .find(|p| p.key == key)?
            .clone();
        d.touch();
        Some(d)
    }
    pub(super) fn snapshots(&self) -> (u64, Vec<DeviceInfo>) {
        let (remaining, peers) = {
            let reg = self.devices.lock().unwrap();
            (reg.remaining(), reg.peers.clone())
        };
        let children = self.child.lock().unwrap().clone();
        let devices = peers
            .iter()
            .map(|p| {
                let connected = p.since.elapsed().as_secs();
                let last = connected.saturating_sub(p.last.load(Ordering::Relaxed));
                let editing = std::iter::once(self)
                    .chain(children.iter().map(AsRef::as_ref))
                    .any(|s| s.lease.lock().unwrap().owned_by(&p.id));
                DeviceInfo {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    connected,
                    last,
                    online: last < 25,
                    editing,
                }
            })
            .collect();
        (remaining, devices)
    }
    fn disconnect(&self, id: &str) -> Result<()> {
        {
            let mut reg = self.devices.lock().unwrap();
            let pos = reg
                .peers
                .iter()
                .position(|p| p.id == id)
                .ok_or_else(|| failure("设备已断开"))?;
            reg.peers.remove(pos).active.store(false, Ordering::Release);
        }
        self.download.lock().unwrap().take_if(|d| !d.device.valid());
        let children = self.child.lock().unwrap().clone();
        for project in std::iter::once(self).chain(children.iter().map(AsRef::as_ref)) {
            project.lease.lock().unwrap().disconnect(id);
        }
        Ok(())
    }
}
#[derive(Serialize)]
pub(super) struct DeviceInfo {
    id: String,
    name: String,
    connected: u64,
    last: u64,
    pub online: bool,
    editing: bool,
}
impl Server {
    pub fn is_open(&self) -> bool {
        self.access.valid()
    }
    pub fn manage(&mut self, op: &str, id: Option<&str>) -> Result<DesktopLink> {
        if !self.access.valid() {
            return Err(failure("共享已结束"));
        }
        match op {
            "invite" => {
                let pin = token()?;
                let base = self.link.url.split('#').next().unwrap_or_default();
                let url = format!("{base}#{pin}");
                let qr = qr_code(&url)?;
                self.access.devices.lock().unwrap().pending = Some((pin, Instant::now()));
                self.link.url = url;
                self.link.qr = qr;
            }
            "cancel" if self.access.paired.load(Ordering::Acquire) => {
                self.access.devices.lock().unwrap().pending = None
            }
            "revoke" => self.access.disconnect(id.unwrap_or_default())?,
            "list" => {}
            _ => {
                return Err(Error::new(
                    "INVALID_ARGUMENT",
                    "请选择 list、invite、cancel 或 revoke",
                ));
            }
        }
        Ok(self.desktop_info())
    }
}
#[tauri::command]
pub async fn remote_device(
    state: tauri::State<'_, Sharing>,
    op: String,
    id: Option<String>,
) -> Result<DesktopLink> {
    let sharing = state.0.clone();
    tokio::task::spawn_blocking(move || {
        sharing
            .lock()
            .unwrap()
            .server
            .as_mut()
            .ok_or_else(|| failure("共享已结束"))?
            .manage(&op, id.as_deref())
    })
    .await
    .map_err(failure)?
}

#[test]
fn expired_invites_and_idle_devices_do_not_extend_access() {
    let tmp = tempfile::tempdir().unwrap();
    let s = Access::new(tmp.path().to_owned()).unwrap();
    let mut headers = HeaderMap::new();
    headers.insert("user-agent", "iPhone Safari/1".parse().unwrap());
    headers.insert("x-hatecut", s.pin.parse().unwrap());
    let mut reg = s.devices.lock().unwrap();
    assert!(reg.accepts(&headers));
    reg.pending.as_mut().unwrap().1 -= std::time::Duration::from_secs(301);
    assert!(!reg.accepts(&headers));
    let mut peer = Device::new("iPhone Safari/1").unwrap();
    Arc::get_mut(&mut peer).unwrap().since -= std::time::Duration::from_secs(30);
    reg.peers.push(peer.clone());
    drop(reg);
    let info = &s.snapshots().1[0];
    assert_eq!(info.name, "iPhone · Safari");
    assert!(!info.online);
    assert!(s.authenticate(&peer.key).is_some());
    assert!(s.snapshots().1[0].online);
    s.disconnect(&peer.id).unwrap();
    assert!(!peer.valid());
    assert!(s.authenticate(&peer.key).is_none());
}
