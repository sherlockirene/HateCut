mod python;
use super::{Annotation, Item, Request, SpeechResult, performance};
use crate::components::windows::device;
use crate::live::{Error, Result};
use serde::Deserialize;
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Stdio},
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant},
};

#[derive(Deserialize, Clone, PartialEq)]
pub(crate) struct Profiles {
    #[serde(skip)]
    pub asr_only: bool,
    // Only internal native routes can opt in. Custom Python profiles also
    // carry timing identities, but cannot declare this capability via JSON.
    #[serde(skip)]
    native_route: bool,
    pub transcribe: Profile,
    pub vad: Option<Profile>,
    pub align: Profile,
    pub punctuate: Option<Profile>,
}
#[derive(Deserialize, PartialEq, Clone)]
pub(crate) struct Profile {
    #[serde(skip)]
    pub(crate) missing: bool,
    #[serde(skip)]
    pub(crate) windows_device: bool,
    #[serde(skip)]
    identity: Option<std::sync::Arc<str>>,
    program: PathBuf,
    #[serde(default)]
    args: Vec<String>,
    pub model: String,
    #[serde(rename = "maxInputMs")]
    pub max_input_ms: Option<u64>,
}

impl Profile {
    pub(crate) fn input_limit_us(&self) -> u64 {
        let max = super::segmentation::MAX_INPUT;
        self.max_input_ms.unwrap_or(max / 1000).min(max / 1000) * 1000
    }
}

impl Profiles {
    pub(crate) fn managed_native(&self) -> bool {
        self.native_route
            && self.transcribe.identity.is_some()
            && self.align.identity.is_some()
            && self
                .vad
                .as_ref()
                .is_some_and(|v| v.identity.is_some() && !v.missing)
            && !self.align.missing
            && !self.transcribe.missing
    }
    pub(crate) fn from_native(route: crate::components::profiles::Route) -> Self {
        let program = route.executable();
        let root = route.runtime;
        let profile = |op: &str, model: &str, dir: Option<PathBuf>| {
            let missing = dir.is_none();
            let dir = dir.unwrap_or_else(|| root.clone());
            Profile {
                windows_device: false,
                missing,
                identity: Some(route.identity.clone()),
                program: program.clone(),
                args: vec![op.into(), dir.to_string_lossy().into_owned()],
                model: if missing {
                    format!("{model} 未安装")
                } else {
                    format!(
                        "{model} / ONNX · {}",
                        dir.file_name().unwrap().to_string_lossy()
                    )
                },
                max_input_ms: None,
            }
        };
        Self {
            asr_only: false,
            native_route: true,
            transcribe: profile("transcribe", "SenseVoiceSmall", route.sensevoice),
            align: profile("align", "fa-zh", route.align),
            vad: route.vad.map(|d| profile("vad", "Silero VAD", Some(d))),
            punctuate: route
                .punctuate
                .map(|dir| profile("punctuate", "CT-Transformer", Some(dir))),
        }
    }

    pub(crate) fn use_coreml(
        &mut self,
        program: PathBuf,
        model: PathBuf,
        version: &str,
        identity: &str,
    ) {
        self.transcribe.missing = false;
        self.transcribe.program = program;
        self.transcribe.args = vec!["transcribe".into(), model.to_string_lossy().into_owned()];
        self.transcribe.model = format!("SenseVoiceSmall / Core ML · {version}");
        self.transcribe.identity = Some(
            format!(
                "Apple 芯片加速转写 · Core ML · {version} · {}",
                &identity[..12]
            )
            .into(),
        );
    }

    pub(crate) fn bind_timings(&self) {
        performance::bind(self.transcribe.identity.clone());
    }

    pub(crate) fn load() -> Result<Self> {
        if let Some(trial) = crate::perf::scope::current() {
            let mut profiles = Self::from_native(trial.route.clone());
            if let Some(probe) = &trial.fa_probe {
                for p in [
                    Some(&mut profiles.transcribe),
                    Some(&mut profiles.align),
                    profiles.vad.as_mut(),
                    profiles.punctuate.as_mut(),
                ]
                .into_iter()
                .flatten()
                {
                    p.program = probe.program.clone();
                    p.args.push(trial.align_threads.to_string());
                    p.args.push(trial.asr_threads.to_string());
                }
            }
            if let Some(diag) = &trial.asr {
                profiles.transcribe.program = diag.program.clone();
                profiles.transcribe.args.push(diag.threads.to_string());
                if let Some(ort) = &diag.ort {
                    profiles
                        .transcribe
                        .args
                        .push(ort.config.to_string_lossy().into_owned());
                }
                profiles.transcribe.identity = Some(
                    format!(
                        "原生 ONNX · 诊断 ASR {} 线程 · worker {} · 已安装组件 {}",
                        diag.threads,
                        &diag.digest[..12],
                        trial.route.identity
                    )
                    .into(),
                );
            }
            return Ok(profiles);
        }
        let explicit = std::env::var_os("PODCAST_SPEECH_CONFIG").map(PathBuf::from);
        if crate::components::dev_borrow::ENABLED && explicit.is_some() {
            return Err(Error::new(
                "DEV_MODELS_CONFIG",
                "开发模型复用与显式语音配置冲突。请使用所需配置重新启动开发版。",
            ));
        }
        let path = if let Some(path) = explicit {
            path
        } else {
            if cfg!(windows)
                && !Self::default_path().is_some_and(|p| p.exists())
                && let Some(profiles) = crate::components::windows::profiles()?
            {
                return Ok(profiles);
            }
            if let Some(profiles) = crate::components::profiles::effective()? {
                return Ok(profiles);
            }
            if crate::components::worker_bundle::ENABLED {
                return Err(Error::new(
                    "COMPONENT_WORKER",
                    "未找到此版本配套的语音程序或兼容运行库，请检查组件。",
                ));
            }
            Self::default_path()
                .ok_or_else(|| Error::new("SPEECH_CONFIG", "未配置转写和对齐模型。"))?
        };
        let bytes = std::fs::read(&path).map_err(|error| {
            Error::new(
                "SPEECH_CONFIG",
                format!("无法读取语音模型配置 {}：{error}", path.display()),
            )
        })?;
        // A known Python fallback and the same explicitly chosen backend
        // must report the same worker fingerprint. Retain custom configs.
        Self::from_config(&bytes, true).or_else(|_| Self::from_config(&bytes, false))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Span {
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Deserialize)]
struct Response {
    adapter: Option<String>,
    #[serde(rename = "asrTrace")]
    asr_trace: Option<serde_json::Value>,
    #[serde(rename = "configuredThreads")]
    configured_threads: Option<u8>,
    #[serde(rename = "peakRssBytes")]
    peak_rss_bytes: Option<usize>,
    spans: Option<Vec<Span>>,
    text: Option<String>,
    items: Option<Vec<Item>>,
    #[serde(default)]
    annotations: Option<Vec<Annotation>>,
    error: Option<String>,
}

pub(crate) struct Worker {
    retry: Option<Box<Profile>>,
    receipt: Option<(String, &'static str)>,
    backend: performance::Backend,
    first: bool,
    child: Child,
    ort_trace: bool,
    output: Receiver<std::io::Result<String>>,
}

fn worker_error(error: impl ToString) -> Error {
    Error::new("SPEECH_WORKER", error.to_string())
}

fn missing_response() -> Error {
    worker_error("语音模型没有返回结果。")
}

impl Worker {
    pub(crate) fn start(profile: &Profile) -> Result<Self> {
        if profile.missing {
            return Err(Error::new(
                "SPEECH_CONFIG",
                format!("本地语音组件暂不可用，{}。", profile.model),
            ));
        }
        if cfg!(windows) && profile.windows_device {
            return Self::accelerated(profile, &device::mode());
        }
        Self::spawn(profile, None)
    }

    fn accelerated(profile: &Profile, mode: &str) -> Result<Self> {
        let op = profile.args[0].clone();
        if mode != "onnx-cpu" {
            let mut gpu = profile.clone();
            gpu.program = profile
                .program
                .with_file_name("directml")
                .join("podcast-speech.exe");
            if let Ok(mut worker) = Self::spawn(&gpu, Some(mode)) {
                worker.retry = Some(Box::new(profile.clone()));
                worker.receipt = Some((op, "DirectML"));
                return Ok(worker);
            }
        }
        let mut cpu = Self::spawn(profile, None)?;
        cpu.receipt = Some((
            op,
            if mode == "onnx-cpu" {
                "CPU"
            } else {
                "CPU 回退"
            },
        ));
        Ok(cpu)
    }

    fn spawn(profile: &Profile, mode: Option<&str>) -> Result<Self> {
        let _spawn = if crate::perf::scope::active() {
            profile
                .args
                .first()
                .and_then(|op| crate::perf::timeline::spawn(op))
        } else {
            None
        };
        let mut command = crate::background_command(&profile.program);
        if crate::components::dev_borrow::ENABLED {
            for (name, _) in
                std::env::vars_os().filter(|(name, _)| name.to_string_lossy().starts_with("DYLD_"))
            {
                command.env_remove(name);
            }
        }
        if let Some(mode) = mode {
            command.env("HATECUT_DEVICE", mode);
        }
        let mut child = command
            .args(&profile.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(if crate::perf::scope::active() {
                Stdio::null()
            } else {
                Stdio::inherit()
            })
            .spawn()
            .map_err(worker_error)?;
        let ort_trace = crate::perf::scope::current().is_some_and(|trial| {
            trial
                .asr
                .as_ref()
                .is_some_and(|asr| asr.ort.is_some() && profile.program == asr.program)
        });
        let stdout = child.stdout.take().expect("piped stdout");
        let (send, output) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                if send.send(line).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            retry: None,
            receipt: None,
            backend: profile
                .identity
                .clone()
                .map(performance::Backend::WorkerRoute)
                .unwrap_or_else(|| performance::Backend::from_program(&profile.program)),
            first: true,
            child,
            ort_trace,
            output,
        })
    }

    pub(crate) fn infer(
        &mut self,
        request: Request<'_>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Vec<Item>> {
        Ok(self.recognize(request, cancelled)?.items)
    }

    pub(crate) fn recognize(
        &mut self,
        request: Request<'_>,
        cancelled: impl Fn() -> bool,
    ) -> Result<SpeechResult> {
        self.recognize_for(false, request, cancelled)
    }

    // Standalone emotion analysis uses the transcribe wire protocol but
    // represents a different task. Inline ASR annotations are not a second job.
    pub(crate) fn recognize_for(
        &mut self,
        annotation: bool,
        request: Request<'_>,
        cancelled: impl Fn() -> bool,
    ) -> Result<SpeechResult> {
        let _elapsed = super::timing::request(&request, annotation);
        self.exchange(request, cancelled, |response| {
            response.items.map(|items| SpeechResult {
                items,
                annotations: response.annotations,
            })
        })
    }

    pub(crate) fn detect(
        &mut self,
        audio: &std::path::Path,
        cancelled: impl Fn() -> bool,
    ) -> Result<Vec<Span>> {
        let _elapsed = super::timing::stage(super::timing::Stage::Vad);
        self.exchange(Request::Vad { audio }, cancelled, |response| response.spans)
    }

    pub(crate) fn punctuate(&mut self, text: &str, cancelled: impl Fn() -> bool) -> Result<String> {
        let _elapsed = super::timing::stage(super::timing::Stage::Punctuate);
        self.exchange(Request::Punctuate { text }, cancelled, |response| {
            response.text
        })
    }

    fn exchange<T>(
        &mut self,
        request: Request<'_>,
        cancelled: impl Fn() -> bool,
        extract: impl Fn(Response) -> Option<T>,
    ) -> Result<T> {
        let result = self.exchange_once(&request, &cancelled, &extract);
        if self.retry.is_some()
            && result.as_ref().is_err_and(|e| e.code != "SPEECH_CANCELLED")
            && !cancelled()
            && !crate::perf::scope::cancelled()
            && let Some(profile) = self.retry.take()
        {
            let _ = self.child.kill();
            let _ = self.child.wait();
            *self = Self::spawn(&profile, None)?;
            self.receipt = Some((profile.args[0].clone(), "CPU 回退"));
            return self.exchange_once(&request, cancelled, extract);
        }
        result
    }

    fn exchange_once<T>(
        &mut self,
        request: &Request<'_>,
        cancelled: impl Fn() -> bool,
        extract: impl FnOnce(Response) -> Option<T>,
    ) -> Result<T> {
        let started = performance::start();
        let first = std::mem::replace(&mut self.first, false);
        let _request = crate::perf::timeline::request(request, first);
        let input = self.child.stdin.as_mut().expect("piped stdin");
        serde_json::to_writer(&mut *input, &request)?;
        input
            .write_all(b"\n")
            .and_then(|_| input.flush())
            .map_err(worker_error)?;
        if let Some(trial) = crate::perf::scope::current() {
            if matches!(request, Request::Transcribe { .. }) {
                trial
                    .count
                    .transcriptions
                    .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
            performance::full::sent(request);
        }
        let deadline = Instant::now() + Duration::from_secs(180);
        loop {
            if cancelled() || crate::perf::scope::cancelled() {
                return Err(Error::new("SPEECH_CANCELLED", "语音任务已取消。"));
            }
            if Instant::now() >= deadline {
                return Err(Error::new("SPEECH_TIMEOUT", "本地语音模型处理超时。"));
            }
            match self.output.recv_timeout(Duration::from_millis(200)) {
                Ok(line) => {
                    let mut response: Response =
                        serde_json::from_str(&line.map_err(worker_error)?).map_err(worker_error)?;
                    if let Some(ref error) = response.error {
                        return Err(worker_error(error));
                    }
                    if let Some(t) = crate::perf::scope::current()
                        && t.fa_probe.is_some()
                    {
                        use std::sync::atomic::Ordering;
                        let (lane, expected) = match request {
                            Request::Transcribe { .. } => (0, t.asr_threads),
                            Request::Align { .. } => (1, t.align_threads),
                            Request::Vad { .. } => (2, 1),
                            Request::Punctuate { .. } => (3, 1),
                        };
                        let peak = response.peak_rss_bytes.unwrap_or(0);
                        if response.configured_threads != Some(expected) || peak == 0 {
                            t.count.bad_receipt.store(true, Ordering::Relaxed);
                            return Err(worker_error("工作进程线程或内存回执不匹配。"));
                        }
                        t.count.worker_peak[lane].fetch_max(peak, Ordering::Relaxed);
                    }
                    let trace = response.asr_trace.take();
                    let adapter = response.adapter.take();
                    let result = extract(response).ok_or_else(missing_response)?;
                    if let Some((op, provider)) = self.receipt.take() {
                        let label = adapter
                            .map_or_else(|| provider.into(), |a| format!("{provider} · {a}"));
                        device::record(&op, &label);
                    }
                    if let Some(started) = started {
                        let elapsed = started.elapsed();
                        if matches!(request, Request::Transcribe { .. })
                            && let Some(trial) = crate::perf::scope::current()
                            && let Some(asr) = &trial.asr
                        {
                            asr.record(first, elapsed.ms(), trace)?;
                        }
                        performance::received(request, self.backend.clone(), first, elapsed);
                    }
                    return Ok(result);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(worker_error("语音模型进程提前退出。"));
                }
            }
        }
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        if self.ort_trace
            && let Some(trial) = crate::perf::scope::current()
            && let Some(ort) = trial.asr.as_ref().and_then(|asr| asr.ort.as_ref())
            && ort.finish(&mut self.child)
        {
            return;
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn gpu_exit_replays_the_same_request_once_on_cpu() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let gpu = root.path().join("directml");
        std::fs::create_dir(&gpu).unwrap();
        let exe = gpu.join("podcast-speech.exe");
        std::fs::write(&exe, "#!/bin/sh\nread q\nexit 1\n").unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        let cpu = root.path().join("cpu");
        std::fs::write(
            &cpu,
            r#"#!/bin/sh
while read -r q; do
  case "$q" in *sample.wav*) echo '{"items":[]}' ;; *) exit 2 ;; esac
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&cpu, std::fs::Permissions::from_mode(0o755)).unwrap();
        let profile = Profile {
            windows_device: false,
            program: cpu,
            args: vec!["align".into()],
            identity: None,
            missing: false,
            model: "test".into(),
            max_input_ms: None,
        };
        let mut worker = Worker::accelerated(&profile, "directml").unwrap();
        assert!(worker.retry.is_some());
        for _ in 0..2 {
            worker
                .infer(
                    Request::Align {
                        audio: std::path::Path::new("sample.wav"),
                        units: &[],
                    },
                    || false,
                )
                .unwrap();
            assert!(worker.retry.is_none());
        }
        assert!(
            Worker::accelerated(&profile, "onnx-cpu")
                .unwrap()
                .retry
                .is_none()
        );
    }

    #[test]
    fn python_fingerprints_do_not_grant_native_capabilities() {
        let stage = serde_json::json!({"program":"python3","model":"custom"});
        let data =
            serde_json::json!({"transcribe":stage,"align":stage,"vad":stage,"native_route":true});
        let profiles = Profiles::from_config(data.to_string().as_bytes(), false).unwrap();
        assert!(profiles.transcribe.identity.is_some());
        assert!(!profiles.managed_native());
    }

    #[test]
    fn speech_performance_records_only_matching_successful_replies() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("performance.podedit");
        performance::snapshot(&project, performance::Action::Start);
        let _scope = performance::enter(&project);
        let profile = Profile {
            windows_device: false,
            program: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                r#"for reply in '{"text":"ok"}' '{}' '{"error":"fail"}' '{"text":"late"}'; do
                    read -r request || exit
                    echo "$reply"
                done"#
                    .into(),
            ],
            missing: false,
            identity: None,
            model: "private-model-name".into(),
            max_input_ms: None,
        };
        let mut worker = Worker::start(&profile).unwrap();
        assert_eq!(worker.punctuate("private-text", || false).unwrap(), "ok");
        assert!(worker.punctuate("missing", || false).is_err());
        assert!(worker.punctuate("failed", || false).is_err());
        assert!(worker.punctuate("cancelled", || true).is_err());
        let report = performance::snapshot(&project, performance::Action::Stop);
        assert!(!report.text().contains("private"));
        let rows = serde_json::to_value(report).unwrap()["rows"].clone();
        if performance::available() {
            assert_eq!(rows[0]["event"], "punctuate");
            assert_eq!(rows[0]["count"], 1);
            assert_eq!(rows[0]["firstCount"], 1);
        } else {
            assert_eq!(rows, serde_json::json!([]));
        }
    }
}
