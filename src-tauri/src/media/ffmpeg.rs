use crate::live::{Error, Result};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};
use tempfile::NamedTempFile;

pub(crate) const TOOL_NAMES: [&str; 2] = if cfg!(windows) {
    ["ffmpeg.exe", "ffprobe.exe"]
} else {
    ["ffmpeg", "ffprobe"]
};

fn io_error(error: std::io::Error) -> Error {
    Error::new("MEDIA_IO", error.to_string())
}

#[cfg(any(windows, test))]
fn windows_tool(tool: &str, dirs: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    let name = match tool {
        "ffmpeg" => "ffmpeg.exe",
        "ffprobe" => "ffprobe.exe",
        _ => return None,
    };
    dirs.into_iter()
        .find(|dir| {
            dir.is_absolute()
                && dir.join("ffmpeg.exe").is_file()
                && dir.join("ffprobe.exe").is_file()
        })
        .map(|dir| dir.join(name))
}

#[cfg(windows)]
fn executables(tool: &str) -> impl Iterator<Item = PathBuf> {
    let bundled = std::env::current_exe()
        .ok()
        .map(|exe| exe.with_file_name("PodcastMedia"));
    let path = std::env::var_os("PATH").unwrap_or_default();
    windows_tool(
        tool,
        bundled.into_iter().chain(std::env::split_paths(&path)),
    )
    .into_iter()
}

#[cfg(not(windows))]
fn executables(tool: &str) -> impl Iterator<Item = PathBuf> + '_ {
    let system_paths = [
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/opt/local/bin"),
    ];
    let bundled = std::env::current_exe()
        .ok()
        .map(|exe| exe.with_file_name("PodcastMedia"));
    crate::components::active("media")
        .into_iter()
        .chain(bundled.filter(|dir| dir.join("ffmpeg").is_file() && dir.join("ffprobe").is_file()))
        .chain(system_paths)
        .map(move |dir| dir.join(tool))
        .chain(std::iter::once(PathBuf::from(tool)))
}

pub(crate) fn commands(tool: &str) -> impl Iterator<Item = Command> + '_ {
    executables(tool).map(crate::background_command)
}

pub(crate) fn trace_start(kind: &str) {
    if std::env::var_os("HATECUT_BENCH_THREADS").is_some() {
        eprintln!("HC_MEDIA {kind}");
    }
}

fn tool_missing(tool: &str) -> Error {
    Error::new(
        "MEDIA_TOOL_MISSING",
        format!("未找到 {tool}。请安装 FFmpeg（包含 ffprobe），或重新安装带媒体工具的内测包。"),
    )
}

pub(crate) fn run(tool: &str, args: &[&std::ffi::OsStr]) -> Result<Output> {
    let _usage = crate::components::usage_guard()?;
    for mut command in commands(tool) {
        match command.args(args).output() {
            Ok(output) if output.status.success() => {
                trace_start(tool);
                return Ok(output);
            }
            Ok(output) => {
                let details = String::from_utf8_lossy(&output.stderr);
                return Err(Error::new(
                    if tool == "ffprobe" {
                        "MEDIA_PROBE_FAILED"
                    } else {
                        "MKV_EXTRACT_FAILED"
                    },
                    format!(
                        "媒体处理失败。{tool}：{}",
                        details.lines().take(3).collect::<Vec<_>>().join(" ")
                    ),
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(io_error(error)),
        }
    }
    Err(tool_missing(tool))
}

pub(crate) fn encode_pcm(
    args: &[&std::ffi::OsStr],
    write_pcm: impl FnOnce(&mut dyn Write) -> Result<()>,
) -> Result<()> {
    let mut diagnostic = tempfile::tempfile().map_err(io_error)?;
    let _usage = crate::components::usage_guard()?;
    for mut command in commands("ffmpeg") {
        let mut child = match command
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::from(diagnostic.try_clone().map_err(io_error)?))
            .spawn()
        {
            Ok(child) => child,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(io_error(error)),
        };
        trace_start("encode");
        let mut stdin = child.stdin.take().unwrap();
        let result = write_pcm(&mut stdin);
        drop(stdin);
        let status = child.wait().map_err(io_error)?;
        if !status.success() {
            use std::io::Seek;
            diagnostic.rewind().map_err(io_error)?;
            let mut message = Vec::new();
            diagnostic
                .take(4096)
                .read_to_end(&mut message)
                .map_err(io_error)?;
            return Err(Error::new(
                "OUTPUT_IO",
                format!(
                    "FFmpeg WAV 封装失败：{}",
                    String::from_utf8_lossy(&message).trim()
                ),
            ));
        }
        return result;
    }
    Err(tool_missing("ffmpeg"))
}

pub(crate) fn decode_pcm<T>(
    args: &[&std::ffi::OsStr],
    read_pcm: impl FnOnce(&mut dyn Read) -> Result<T>,
) -> Result<T> {
    let mut decoder = start_pcm(args)?;
    let value = read_pcm(decoder.stdout())?;
    decoder.finish()?;
    Ok(value)
}

pub(crate) struct PcmDecoder {
    child: std::process::Child,
    diagnostic: std::fs::File,
    _usage: Option<std::fs::File>,
    finished: bool,
}
impl Drop for PcmDecoder {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}
impl PcmDecoder {
    pub(crate) fn stdout(&mut self) -> &mut std::process::ChildStdout {
        self.child.stdout.as_mut().expect("piped decoder stdout")
    }
    pub(crate) fn finish(mut self) -> Result<()> {
        drop(self.child.stdout.take());
        let status = self.child.wait().map_err(io_error)?;
        self.finished = true;
        let diagnostic = &mut self.diagnostic;
        if !status.success() {
            use std::io::Seek;
            diagnostic.rewind().map_err(io_error)?;
            let mut message = Vec::new();
            diagnostic
                .take(4096)
                .read_to_end(&mut message)
                .map_err(io_error)?;
            return Err(Error::new(
                "MKV_EXTRACT_FAILED",
                format!(
                    "媒体解码失败。FFmpeg：{}",
                    String::from_utf8_lossy(&message).trim(),
                ),
            ));
        }
        Ok(())
    }
}

pub(crate) fn start_pcm(args: &[&std::ffi::OsStr]) -> Result<PcmDecoder> {
    let diagnostic = tempfile::tempfile().map_err(io_error)?;
    let _usage = crate::components::usage_guard()?;
    for mut command in commands("ffmpeg") {
        let child = match command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(diagnostic.try_clone().map_err(io_error)?))
            .spawn()
        {
            Ok(child) => child,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(io_error(error)),
        };
        trace_start("decode");
        return Ok(PcmDecoder {
            child,
            diagnostic,
            _usage,
            finished: false,
        });
    }
    Err(tool_missing("ffmpeg"))
}

pub(crate) fn extract_audio(input: &Path) -> Result<Vec<u8>> {
    fn word(value: &str) -> &std::ffi::OsStr {
        std::ffi::OsStr::new(value)
    }
    let track = crate::media::probe(input)
        .map_err(|error| {
            if error.code == "MEDIA_NO_AUDIO" {
                Error::new("MKV_NO_AUDIO", error.message)
            } else {
                error
            }
        })?
        .primary_stream_index;
    let stream = format!("0:{track}");
    let result = NamedTempFile::new().map_err(io_error)?;
    run(
        "ffmpeg",
        &[
            word("-nostdin"),
            word("-hide_banner"),
            word("-loglevel"),
            word("error"),
            word("-y"),
            word("-protocol_whitelist"),
            word("file,pipe"),
            word("-i"),
            input.as_os_str(),
            word("-map"),
            word(&stream),
            word("-af"),
            word("aresample=24000:async=1:first_pts=0"),
            word("-ac"),
            word("2"),
            word("-c:a"),
            word("pcm_s16le"),
            word("-f"),
            word("wav"),
            result.path().as_os_str(),
        ],
    )?;
    std::fs::read(result.path()).map_err(io_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn background_process_has_no_console_and_keeps_pipes() {
        const KEY: &str = "HATECUT_TEST_CONSOLE_CHILD";
        if std::env::var_os(KEY).is_some() {
            // SAFETY: GetConsoleWindow takes no arguments and returns a borrowed handle.
            assert!(unsafe { windows::Win32::System::Console::GetConsoleWindow() }.is_invalid());
            println!("stdout-ready");
            eprintln!("stderr-ready");
            return;
        }
        let output = crate::background_command(std::env::current_exe().unwrap())
            .env(KEY, "1")
            .args([
                "background_process_has_no_console_and_keeps_pipes",
                "--nocapture",
            ])
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert!(String::from_utf8_lossy(&output.stdout).contains("stdout-ready"));
        assert!(String::from_utf8_lossy(&output.stderr).contains("stderr-ready"));
    }

    #[test]
    fn windows_tools_require_one_complete_absolute_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let bundled = tmp.path().join("内置 工具");
        let system = tmp.path().join("bin");
        for dir in [&bundled, &system] {
            std::fs::create_dir(dir).unwrap();
        }
        let find = |tool| windows_tool(tool, [PathBuf::from("."), bundled.clone(), system.clone()]);
        std::fs::write(bundled.join("ffmpeg.exe"), []).unwrap();
        std::fs::write(system.join("ffprobe.exe"), []).unwrap();
        assert_eq!(find("ffmpeg"), None);
        assert_eq!(find("ffprobe"), None);
        std::fs::write(system.join("ffmpeg.exe"), []).unwrap();
        assert_eq!(find("ffmpeg"), Some(system.join("ffmpeg.exe")));
        std::fs::write(bundled.join("ffprobe.exe"), []).unwrap();
        assert_eq!(find("ffprobe"), Some(bundled.join("ffprobe.exe")));
        assert_eq!(find("ffmpeg"), Some(bundled.join("ffmpeg.exe")));
    }

    #[test]
    fn extracts_a_real_mkv_and_reports_a_container_without_audio() {
        fn word(value: &str) -> &std::ffi::OsStr {
            std::ffi::OsStr::new(value)
        }
        let sample = NamedTempFile::new().unwrap();
        let args = [
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440",
            "-t",
            "0.25",
            "-c:a",
            "pcm_s16le",
            "-f",
            "matroska",
        ];
        let mut arguments = args.iter().map(|value| word(value)).collect::<Vec<_>>();
        arguments.push(sample.path().as_os_str());
        if let Err(error) = run("ffmpeg", &arguments) {
            if error.code == "MEDIA_TOOL_MISSING" {
                return;
            }
            panic!("{error:?}");
        }
        let wave = extract_audio(sample.path()).unwrap();
        assert_eq!(&wave[..4], b"RIFF");
        assert!(wave.len() > 23_000);
        let video = NamedTempFile::new().unwrap();
        let args = [
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=s=16x16",
            "-t",
            "0.1",
            "-c:v",
            "ffv1",
            "-f",
            "matroska",
        ];
        let mut arguments = args.iter().map(|value| word(value)).collect::<Vec<_>>();
        arguments.push(video.path().as_os_str());
        run("ffmpeg", &arguments).unwrap();
        assert_eq!(
            extract_audio(video.path()).unwrap_err().code,
            "MKV_NO_AUDIO"
        );
    }
}
