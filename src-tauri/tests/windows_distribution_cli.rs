#![cfg(windows)]

use serde_json::Value;
use std::process::Command;

fn call(args: &[&str]) -> Value {
    let out = Command::new(env!("CARGO_BIN_EXE_podcastctl"))
        .env_remove("PODCAST_SPEECH_CONFIG")
        .env("PODCAST_COMPONENT_SOURCE", "https://example.invalid/mac")
        .args(args)
        .output()
        .unwrap();
    let reply: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(reply["ok"], out.status.success(), "{reply}");
    reply
}

#[test]
fn no_managed_packages_or_implicit_network() {
    let list = call(&["components", "list"]);
    assert_eq!(list["result"]["source"], "");
    assert_eq!(call(&["components", "catalog"]), list);
    let models = list["result"]["models"].as_array().unwrap();
    assert_eq!(models.len(), 6);
    for row in models {
        assert_eq!(row["installed"], false);
        assert_eq!(row["error"]["code"], "COMPONENT_PLATFORM");
    }
    let tmp = tempfile::tempdir().unwrap();
    let input = tmp.path().to_str().unwrap();
    std::fs::write(
        tmp.path().join("speech.json"),
        br#"{"arch":"x86_64","os":"macos"}"#,
    )
    .unwrap();
    std::fs::write(tmp.path().join("speech.json.sig"), b"invalid").unwrap();
    for op in ["install", "repair", "inspect", "update", "setup"] {
        let reply = call(&["components", op, "--id", "speech", "--input", input]);
        assert_eq!(reply["error"]["code"], "COMPONENT_PLATFORM", "{reply}");
    }
    assert_eq!(call(&["components", "list"]), list);
    assert_eq!(
        call(&["components", "profiles"])["result"]["nativeReady"],
        false
    );
    assert_eq!(
        call(&["components", "activate", "--id", "onnx-cpu"])["error"]["code"],
        "PROFILE_UNAVAILABLE"
    );
}

#[test]
fn updater_never_downloads_a_mac_package() {
    let tmp = tempfile::tempdir().unwrap();
    let output = tmp.path().join("update.zip");
    assert_eq!(call(&["update", "check"])["result"]["channel"], "disabled");
    assert_eq!(
        call(&["update", "check", "--input", "http://127.0.0.1:1"])["error"]["code"],
        "UPDATE_SOURCE"
    );
    assert_eq!(
        call(&["update", "download", "--output", output.to_str().unwrap()])["error"]["code"],
        "UPDATE_SOURCE"
    );
    assert_eq!(
        call(&["update", "verify", "--input", tmp.path().to_str().unwrap()])["error"]["code"],
        "UPDATE_SOURCE"
    );
    assert!(!output.exists());
}
