//! A one-shot local document-open request, not a second speech runner.
use super::{Paths, identity, io, skill_version::checked_directory};
use crate::{
    live::{Error, Result, Store},
    project::{
        background,
        speech_jobs::{HandoffState, SpeechEvent},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[cfg(not(windows))]
use std::process::{Command, Stdio};
#[cfg(windows)]
mod windows_launch;

const EXTENSION: &str = "hatecut-speech-request";
const VALID_FOR: Duration = Duration::from_secs(120);
const LIMIT: u64 = 12 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    path: PathBuf,
    project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    show: Option<ShowProject>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ShowProject {
    transcribe: bool,
    codex: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreparedProject {
    pub(crate) path: PathBuf,
    pub(crate) project_id: String,
    pub(crate) ticket: Option<String>,
    pub(crate) deleted: bool,
    title: String,
    state: HandoffState,
    codex: bool,
    start_speech: bool,
}

pub(crate) fn is_request(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == EXTENSION)
}

fn request_root() -> Result<PathBuf> {
    let root = Paths::user()?.root.join("speech-handoffs");
    checked_directory(&root)?;
    Ok(root)
}

fn changed() -> Error {
    Error::new("PROJECT_CHANGED", "工程身份已变化，请重新选择。")
}

impl Request {
    fn store(&self) -> Result<Store> {
        if !self.path.is_absolute() || identity(&self.path)? != self.project_id {
            return Err(changed());
        }
        Store::open(&self.path)
    }

    fn reply(&self, state: HandoffState, detail: &str) -> Value {
        json!({"path":self.path,"projectId":self.project_id,"state":state,"detail":detail})
    }
}

fn request_file(request: &Request) -> Result<tempfile::NamedTempFile> {
    let root = request_root()?;
    fs::create_dir_all(&root).map_err(io)?;
    checked_directory(&root)?;
    // Only expire our own inactive carriers, not arbitrary files in this directory.
    for entry in fs::read_dir(&root).map_err(io)?.flatten() {
        if entry.file_name().to_string_lossy().starts_with("speech-")
            && is_request(&entry.path())
            && entry.metadata().is_ok_and(|m| m.is_file() && expired(&m))
        {
            let _ = fs::remove_file(entry.path());
        }
    }
    let mut file = tempfile::Builder::new()
        .prefix("speech-")
        .suffix(&format!(".{EXTENSION}"))
        .tempfile_in(root)
        .map_err(io)?;
    serde_json::to_writer(&mut file, request)?;
    file.flush().map_err(io)?;
    Ok(file)
}

fn expired(meta: &fs::Metadata) -> bool {
    meta.modified()
        .ok()
        .and_then(|time| time.elapsed().ok())
        .is_none_or(|age| age > VALID_FOR)
}

// Retry the individual filesystem operation, never the project handoff.
#[cfg(any(windows, test))]
fn retry_windows_claim<T>(mut op: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    for delay in [20, 40, 80, 160, 320] {
        match op() {
            Err(e) if matches!(e.raw_os_error(), Some(32 | 33)) => {
                std::thread::sleep(Duration::from_millis(delay));
            }
            result => return result,
        }
    }
    op()
}

fn claim_io<T>(op: impl FnMut() -> std::io::Result<T>) -> Result<T> {
    #[cfg(windows)]
    let result = retry_windows_claim(op);
    #[cfg(not(windows))]
    let result = {
        let mut op = op;
        op()
    };
    result.map_err(io)
}

fn take_request(path: &Path) -> Result<Request> {
    let root = request_root()?;
    if !is_request(path)
        || path.parent() != Some(root.as_path())
        || !path
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("speech-"))
    {
        return Err(Error::new(
            "SPEECH_HANDOFF_PATH",
            "不是受支持的本机转写交接。",
        ));
    }
    let meta = claim_io(|| fs::symlink_metadata(path))?;
    if !meta.is_file() || meta.len() > LIMIT || expired(&meta) {
        return Err(Error::new("SPEECH_HANDOFF_PATH", "转写交接已失效。"));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = claim_io(|| options.open(path))?;
    if !file.metadata().map_err(io)?.is_file() {
        return Err(Error::new("SPEECH_HANDOFF_PATH", "转写交接已失效。"));
    }
    // Claim the carrier once. A duplicate Opened/argv event is harmless.
    claim_io(|| fs::remove_file(path))?;
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).map_err(io)?;
    if bytes.len() as u64 > LIMIT {
        return Err(Error::new("SPEECH_HANDOFF_PATH", "转写交接超出大小限制。"));
    }
    Ok(serde_json::from_slice(&bytes)?)
}

fn notify(path: &Path, deadline: Instant) -> bool {
    if let Some(receipt) = super::desktop_delivery::send_carrier(path, deadline) {
        return receipt["delivery"] == "received";
    }
    launch(path, deadline)
}

#[cfg(windows)]
fn launch(path: &Path, deadline: Instant) -> bool {
    if Instant::now() >= deadline {
        return false;
    }
    let Some(desktop) = super::windows_bundle::desktop() else {
        return false;
    };
    windows_launch::spawn(&desktop, path)
}

#[cfg(not(windows))]
fn launch(path: &Path, deadline: Instant) -> bool {
    // Do not guess an app by display name, reach an old private install or use
    // a developer checkout as an installed application. No shell interpolation.
    if !cfg!(target_os = "macos") || !crate::distribution::PUBLIC {
        return false;
    }
    let Ok(mut open) = Command::new("/usr/bin/open")
        .args(["-g", "-b", crate::distribution::BUNDLE])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    while Instant::now() < deadline {
        match open.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => std::thread::sleep(Duration::from_millis(30)),
            Err(_) => break,
        }
    }
    // Only this short-lived Launch Services client, never the app.
    if open.kill().is_ok() {
        let _ = open.wait();
    }
    false
}

fn detail(state: HandoffState) -> &'static str {
    match state {
        HandoffState::NotRequested => "已添加工程，按要求未安排转写。",
        HandoffState::Ready => "当前成片已有完整可读文稿。",
        HandoffState::Started => "已观察到 HateCut 领取当前工程的转写任务。",
        HandoffState::Queued => "转写已排队，尚未观察到开始。打开 HateCut 中的此工程可核对进度。",
        HandoffState::Paused => "原转写已暂停；请在 HateCut 继续，不会重复排队。",
        HandoffState::Failed => {
            "原转写有失败、取消或待处理的片段；请在 HateCut 查看，不会自动重排。"
        }
        HandoffState::Empty => "当前成片没有待转写的录音，或已经处理但没有识别到文字。",
        HandoffState::Pending => "还有素材没有文稿，未能确认加入了转写队列。",
        HandoffState::MissingModels if cfg!(windows) => {
            "工程和队列已保留。可执行 components setup --id speech 安装转写和对齐模型，或检查自定义配置后重试。"
        }
        HandoffState::MissingModels => {
            "工程和队列已保留，请在 HateCut 的「模型与组件」检查转写和对齐。"
        }
    }
}

pub fn handoff(path: &Path, project_id: &str) -> Result<Value> {
    let request = Request {
        path: path.canonicalize().map_err(io)?,
        project_id: project_id.to_owned(),
        show: None,
    };
    let store = request.store()?;
    if checked_state(&store)? == HandoffState::Pending {
        store.speech_prepare()?;
    }
    let state = match configured(&store, true) {
        Ok(state) => state,
        Err(error) => return Ok(request.reply(HandoffState::Failed, &error.message)),
    };
    if state != HandoffState::Queued {
        return Ok(request.reply(state, detail(state)));
    }
    deliver(&request, &store, notify)
}

fn checked_state(store: &Store) -> Result<HandoffState> {
    // The sender may still be checking its short receipt when the app
    // consumes the carrier. Brief SQLite contention is not a failed job.
    for _ in 0..4 {
        match store.speech_handoff_state() {
            Err(error) if error.code == "PROJECT_BUSY" => {
                std::thread::sleep(Duration::from_millis(30))
            }
            result => return result,
        }
    }
    store.speech_handoff_state()
}

fn configured(store: &Store, require_speech: bool) -> Result<HandoffState> {
    if !require_speech {
        return Ok(HandoffState::NotRequested);
    }
    let state = checked_state(store)?;
    if state != HandoffState::Queued {
        return Ok(state);
    }
    match store.speech_handoff_models() {
        Ok(()) => Ok(state),
        Err(error)
            if matches!(
                error.code,
                "SPEECH_CONFIG"
                    | "SPEECH_MODELS_MISSING"
                    | "COMPONENT_WORKER"
                    | "DEV_MODELS_CONFIG"
            ) =>
        {
            Ok(HandoffState::MissingModels)
        }
        Err(error) => Err(error),
    }
}

fn prepare(store: &Store) -> Result<HandoffState> {
    if checked_state(store)? == HandoffState::Pending {
        store.speech_prepare()?;
    }
    configured(store, true)
}

pub fn from_audio(
    input: &Path,
    output: Option<&Path>,
    name: Option<&str>,
    transcribe: bool,
) -> Result<Value> {
    from_audio_with_plan(input, output, name, transcribe, None)
}
pub fn from_audio_with_plan(
    input: &Path,
    output: Option<&Path>,
    name: Option<&str>,
    transcribe: bool,
    processing: Option<Value>,
) -> Result<Value> {
    let transcribe = match &processing {
        Some(p) => Store::validate_processing(p.clone())?,
        None => transcribe,
    };
    let input = input
        .canonicalize()
        .map_err(|_| Error::new("MEDIA_NOT_FOUND", "找不到指定的本地录音。"))?;
    if !input.is_file() {
        return Err(Error::new("MEDIA_NOT_FOUND", "请选择一个本地录音文件。"));
    }
    let default_parent = input.parent().ok_or_else(changed)?;
    let root = output
        .unwrap_or(default_parent)
        .canonicalize()
        .map_err(io)?;
    let title = name
        .or_else(|| input.file_stem().and_then(|stem| stem.to_str()))
        .ok_or_else(|| Error::new("INVALID_PROJECT_NAME", "请指定一个可用的项目名称。"))?;
    let (directory, _) = crate::project::files::project_location(&root, title.trim())?;
    let creating = (!directory.exists())
        .then(|| super::work::Task::start("preparing"))
        .flatten();
    let created = Store::create_single_recording(&root, title, input.clone(), processing.clone());
    if let Some(task) = creating {
        task.finish(
            if created.is_ok() {
                "prepared"
            } else {
                "failed"
            },
            None,
        );
    }
    let (path, reused) = created?;
    if let Some(input) = processing {
        let store = Store::open(&path)?;
        if reused && store.processing_status()?["plan"] != input {
            return Err(Error::new(
                "VERSION_CONFLICT",
                "已有工程的处理计划不同，请更换项目名称。",
            ));
        }
    }
    let request = Request {
        project_id: identity(&path)?,
        path,
        show: Some(ShowProject {
            transcribe,
            codex: std::env::var_os("CODEX_THREAD_ID").is_some_and(|id| !id.is_empty()),
        }),
    };
    let store = request.store()?;
    // From here on the project is published. Report its identity even when
    // speech preparation or notification fails, so retries never create anew.
    let (prepared, newly_queued) = if transcribe {
        super::activity::capture_queue(|| prepare(&store))
    } else {
        (Ok(HandoffState::NotRequested), false)
    };
    let (state, message) = match prepared {
        Ok(state) => (state, detail(state).to_owned()),
        Err(error) => (
            HandoffState::Failed,
            format!("工程已保存。{}", error.message),
        ),
    };
    // Post the actual creation before a launch request: an app started by
    // this intake won't treat the older pulse as permission to steal focus.
    if reused && newly_queued {
        super::foreground::pulse();
    }
    // A missing model or opt-out still has a project to surface in the app.
    let mut desktop = json!({"delivery":"unavailable"});
    let sent = request_file(&request).is_ok_and(|file| {
        let file = file.into_temp_path();
        if let Some(receipt) = super::desktop_delivery::send_carrier(
            &file,
            Instant::now() + Duration::from_millis(1800),
        ) {
            desktop = receipt;
            return desktop["delivery"] == "received";
        }
        let sent = launch(&file, Instant::now() + Duration::from_millis(800));
        if sent {
            desktop = json!({"delivery":"sent"});
            let _ = file.keep();
        }
        sent
    });
    let state = if sent && state == HandoffState::Queued {
        store.speech_handoff_state().unwrap_or(state)
    } else {
        state
    };
    let mut result = request.reply(
        state,
        if matches!(state, HandoffState::Started | HandoffState::Ready) {
            detail(state)
        } else {
            &message
        },
    );
    result["desktop"] = desktop;
    result["reused"] = json!(reused);
    result["desktopNotified"] = json!(sent);
    Ok(result)
}

fn deliver(
    request: &Request,
    store: &Store,
    open: impl FnOnce(&Path, Instant) -> bool,
) -> Result<Value> {
    let file = request_file(request)?.into_temp_path();
    // A deadline covers open and receipt observation together. Never wait for
    // a model to load, a manuscript to finish or an App to become visible.
    let deadline = Instant::now() + Duration::from_millis(1250);
    if !open(&file, deadline) {
        return Ok(request.reply(
            HandoffState::Queued,
            "转写已排队，尚未交给桌面。请在 HateCut 打开此工程。",
        ));
    }
    let _ = file.keep(); // A cold App can receive after the CLI exits.
    while Instant::now() < deadline {
        match store.speech_handoff_state() {
            Ok(state) if state != HandoffState::Queued => {
                return Ok(request.reply(state, detail(state)));
            }
            Err(err) if err.code != "PROJECT_BUSY" => return Err(err),
            _ => {}
        }
        std::thread::sleep(Duration::from_millis(75));
    }
    Ok(request.reply(HandoffState::Queued, detail(HandoffState::Queued)))
}

pub(super) fn accept_local(name: &str) -> Result<Option<PreparedProject>> {
    if Path::new(name).file_name().and_then(|v| v.to_str()) != Some(name) {
        return Err(changed());
    }
    let request = take_request(&request_root()?.join(name))?;
    if request.show.is_none() {
        request.store()?;
        tauri::async_runtime::spawn_blocking(move || {
            start_background(&request.path, &request.project_id)
        });
        return Ok(None);
    }
    prepare_display(request)
}

pub(super) fn deleted(path: PathBuf, codex: bool) -> Result<PreparedProject> {
    if !path.is_absolute()
        || !crate::project::files::is_project_file(&path)
        || path.try_exists().map_err(io)?
    {
        return Err(changed());
    }
    Ok(PreparedProject {
        project_id: format!("deleted:{}", path.display()),
        path,
        title: String::new(),
        ticket: None,
        deleted: true,
        state: HandoffState::NotRequested,
        codex,
        start_speech: false,
    })
}

pub(crate) fn accept(path: &Path) -> Result<Option<PreparedProject>> {
    let request = take_request(path);
    #[cfg(windows)]
    if let Err(error) = &request
        && std::env::var_os("HATECUT_TEST_HANDOFF").is_some()
        && let Ok(root) = request_root()
        && let Ok(mut log) = fs::File::create_new(root.join("claim-error.txt"))
    {
        // Only the isolated installer test opts in. No request or project content.
        let _ = writeln!(log, "{}", error.code);
        if error.code == "AGENT_INSTALL_IO" {
            let _ = writeln!(log, "{}", error.message);
        }
    }
    prepare_display(request?)
}

fn prepare_display(request: Request) -> Result<Option<PreparedProject>> {
    let store = request.store()?;
    if let Some(show) = request.show {
        let state = configured(&store, show.transcribe).unwrap_or(HandoffState::Failed);
        let title = store.project_files()?.title.unwrap_or_else(|| {
            request
                .path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        });
        return Ok(Some(PreparedProject {
            ticket: None,
            deleted: false,
            title,
            state,
            codex: show.codex,
            start_speech: show.transcribe
                && matches!(
                    state,
                    HandoffState::Queued | HandoffState::Started | HandoffState::Ready
                ),
            path: request.path,
            project_id: request.project_id,
        }));
    }
    start_background(&request.path, &request.project_id)?;
    Ok(None)
}

pub(crate) fn start_background(path: &Path, project_id: &str) -> Result<()> {
    let request = Request {
        path: path.to_path_buf(),
        project_id: project_id.to_owned(),
        show: None,
    };
    let store = request.store()?;
    if checked_state(&store)? == HandoffState::Queued {
        store.speech_handoff_models()?;
        if let Some(work) = background::handoff(path, "main")? {
            let journal = work.clone();
            store.speech_run_with_events(&work, move |event| {
                if let SpeechEvent::TranscriptSaved { change, .. }
                | SpeechEvent::AlignmentSaved { change, .. } = event
                {
                    journal.published(change);
                }
            })?;
        }
    }
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests;

#[cfg(test)]
#[test]
fn windows_pipe_claim_retries_only_transient_file_errors() {
    use std::io::Error as IoError;
    let mut attempts = 0;
    let value = retry_windows_claim(|| {
        attempts += 1;
        match attempts {
            1 => Err(IoError::from_raw_os_error(32)),
            2 => Err(IoError::from_raw_os_error(33)),
            _ => Ok(17),
        }
    });
    assert_eq!(value.unwrap(), 17);
    assert_eq!(attempts, 3);
    for code in [2, 3, 87] {
        let mut calls = 0;
        let result: std::io::Result<()> = retry_windows_claim(|| {
            calls += 1;
            Err(IoError::from_raw_os_error(code))
        });
        assert_eq!(result.unwrap_err().raw_os_error(), Some(code));
        assert_eq!(calls, 1);
    }
}
