#![cfg(windows)]

use serde_json::Value;
use std::process::Command;

fn storage(args: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_podcastctl"))
        .arg("storage")
        .args(args)
        .output()
        .unwrap();
    let receipt: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(receipt["ok"], output.status.success(), "{receipt}");
    receipt
}

#[test]
fn inspect_uses_local_data_and_never_grants_cleanup() {
    let reply = storage(&["inspect"]);
    let result = &reply["result"];
    assert_eq!(result["scoped"], true, "{reply}");
    assert_eq!(result["cleanableBytes"], 0);
    let root = dirs::data_local_dir()
        .unwrap()
        .join("com.podcasteditor.desktop");
    let rows = result["items"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    for (row, leaf) in rows
        .iter()
        .zip(["components", "sources", "Examples", "Caches"])
    {
        assert_eq!(row["group"], "locked");
        assert_eq!(row["paths"][0], root.join(leaf).to_str().unwrap());
    }
    assert_eq!(storage(&["downloads"])["ok"], true);
    assert_eq!(
        storage(&["downloads", "--apply", "--id", "stale"])["error"]["code"],
        "STORAGE_CHANGED"
    );
    for op in ["reset", "models", "uninstall"] {
        assert_eq!(storage(&[op])["error"]["code"], "STORAGE_SCOPE");
    }
}
