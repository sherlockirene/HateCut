#![cfg(all(
    target_os = "macos",
    any(hatecut_public_release, hatecut_reference_preview)
))]
use serde_json::Value;
use std::{fs, path::Path, process::Command};

const HERE: &str = if cfg!(hatecut_reference_preview) {
    "com.hatecut.reference"
} else {
    "com.hatecut.desktop"
};

fn call(home: &Path, args: &[&str]) -> Value {
    let result = Command::new(env!("CARGO_BIN_EXE_podcastctl"))
        .env_clear()
        .env("HOME", home)
        .env("PATH", "/usr/bin:/bin")
        .args(args)
        .output()
        .unwrap();
    serde_json::from_slice(&result.stdout).unwrap()
}

#[test]
fn shipped_channel_cli_only_inspects_its_namespace_and_requires_explicit_download_cleanup() {
    let f = tempfile::tempdir().unwrap();
    let home = f.path().canonicalize().unwrap();
    let part_name = format!("runtime-libs-v1-{}.part", "9".repeat(64));
    let dirs = [
        HERE,
        "com.podcasteditor.desktop",
        if HERE == "com.hatecut.desktop" {
            "com.hatecut.reference"
        } else {
            "com.hatecut.desktop"
        },
        "podcast-desktop",
    ]
    .map(|id| {
        home.join("Library/Application Support")
            .join(id)
            .join("components")
    });
    for dir in &dirs {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join(&part_name), b"part").unwrap();
        fs::write(dir.join("unknown.part"), b"keep").unwrap();
    }
    let inspect = call(&home, &["storage", "inspect"]);
    assert_eq!(inspect["ok"], true, "{inspect}");
    let plan = &inspect["result"];
    assert_eq!(plan["scoped"], true);
    assert_eq!(plan["bytes"], 8);
    assert_eq!(plan["cleanableBytes"], 4);
    assert_eq!(plan["projectBytes"], 0);
    for row in plan["items"].as_array().unwrap() {
        for path in row["paths"].as_array().unwrap() {
            assert!(Path::new(path.as_str().unwrap()).starts_with(&dirs[0]));
        }
    }
    assert_eq!(
        call(&home, &["storage", "inspect", "--apply"])["error"]["code"],
        "STORAGE_ARGUMENT"
    );
    for op in ["reset", "uninstall", "models"] {
        assert_eq!(
            call(&home, &["storage", op, "--apply"])["error"]["code"],
            "STORAGE_SCOPE"
        );
    }
    assert_eq!(
        call(&home, &["storage", "downloads"])["result"]["applied"],
        false
    );
    assert!(dirs[0].join(&part_name).is_file());
    assert_eq!(
        call(&home, &["storage", "downloads", "--apply"])["ok"],
        true
    );
    assert!(!dirs[0].join(&part_name).exists());
    for dir in &dirs[1..] {
        assert_eq!(fs::read(dir.join(&part_name)).unwrap(), b"part");
    }
    for dir in &dirs {
        assert_eq!(fs::read(dir.join("unknown.part")).unwrap(), b"keep");
    }
}
