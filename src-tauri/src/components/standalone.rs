//! Hosts without a managed component distribution must not open the Mac store.
use super::{IDS, models, names};
use crate::live::{Error, Result};
use serde_json::{Value, json};

const REASON: &str = "Windows 暂无配套组件包。可继续使用独立 FFmpeg 剪辑和导出。";

pub(super) fn action(op: &str, id: &str, input: Option<&str>) -> Result<Value> {
    if cfg!(windows)
        && (input.is_none() || matches!(op, "setup" | "install" | "repair" | "catalog"))
        && let Some(worker) = super::windows::worker()
        && let Some(reply) = super::windows::action(&worker, op, id, input)?
    {
        return Ok(reply);
    }
    let configured = std::env::var_os("PODCAST_SPEECH_CONFIG").is_some();
    match op {
        "list" | "catalog" if input.is_none() || op == "list" => {
            let row = |name: &str| {
                json!({
                    "id":name, "installed":false, "needsRepair":false, "bytes":0,
                    "error":{"code":"COMPONENT_PLATFORM","message":REASON}
                })
            };
            Ok(json!({"items":IDS.map(row), "models":models::ROWS.map(row),
                "source":"", "override":configured, "hasSpeechPreference":false,"asrModel":null}))
        }
        "profiles" if id.is_empty() && input.is_none() => Ok(json!({
            "profiles":[], "nativeReady":false, "asrReady":false, "coremlSupported":false,
            "onnxInstalled":false, "override":configured
        })),
        "profiles" => Err(Error::new("PROFILE_ARGUMENT", "查询推理后端无需参数。")),
        "activate" | "select" if configured => Err(Error::new(
            "PROFILE_OVERRIDE",
            "指定的语音配置优先，不能切换推理后端。",
        )),
        "activate" | "select" => Err(Error::new("PROFILE_UNAVAILABLE", REASON)),
        _ => {
            if !id.is_empty() && id != "setup" {
                names(id)?;
            }
            Err(Error::new("COMPONENT_PLATFORM", REASON))
        }
    }
}

#[test]
fn same_arch_and_local_sources_cannot_enable_managed_operations() {
    let tmp = tempfile::tempdir().unwrap();
    for source in [tmp.path().to_str().unwrap(), "https://example.invalid/mac"] {
        for op in ["install", "inspect", "repair", "catalog", "setup", "update"] {
            assert_eq!(
                action(op, "speech", Some(source)).unwrap_err().code,
                "COMPONENT_PLATFORM"
            );
        }
    }
    assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0);
    assert_eq!(
        action("remove", "../bad", None).unwrap_err().code,
        "COMPONENT_ID"
    );
    let list = action("catalog", "", None).unwrap();
    assert_eq!(list["models"].as_array().unwrap().len(), models::ROWS.len());
    assert_eq!(list["source"], "");
}
