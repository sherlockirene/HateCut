use serde_json::Value;
use std::{path::Path, process::Command};

#[test]
fn codex_integration_checks_the_install_source_and_keeps_channels_separate() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().canonicalize().unwrap();
    let public = home.join(".local/share/podcast-desktop/agent");
    let original = home.join(".agents/skills/podcast-edit/SKILL.md");
    if cfg!(debug_assertions) {
        std::fs::create_dir_all(&public).unwrap();
        std::fs::create_dir_all(original.parent().unwrap()).unwrap();
        std::fs::write(&original, "custom").unwrap();
        std::fs::write(public.join("installation.json"), "untouched").unwrap();
    }
    let source = home.join(format!("podcastctl{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(env!("CARGO_BIN_EXE_podcastctl"), &source).unwrap();
    let run = |exe: &Path, op: &str| -> Value {
        let out = Command::new(exe)
            .env("HOME", &home)
            .env("USERPROFILE", &home)
            .args(["agent", op])
            .output()
            .unwrap();
        let reply: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert!(out.status.success(), "{reply}");
        reply["result"].clone()
    };
    let before = run(&source, "status");
    assert_eq!(before["cli"]["state"], "missing");
    let installed = run(&source, "install");
    assert_eq!(installed["connected"], true);
    assert_eq!(installed["skill"]["state"], "current");
    assert_eq!(
        installed["cli"]["installedVersion"],
        env!("CARGO_PKG_VERSION")
    );
    let cli = Path::new(installed["cliPath"].as_str().unwrap());
    if cfg!(debug_assertions) {
        assert_eq!(installed["channel"], "development");
        assert!(cli.starts_with(home.join(".local/share/podcast-desktop/agent-dev")));
        assert_eq!(std::fs::read_to_string(original).unwrap(), "custom");
        assert_eq!(
            std::fs::read_to_string(public.join("installation.json")).unwrap(),
            "untouched"
        );
    }
    assert_eq!(run(cli, "status")["compatible"], true);
    let manifest = cli.with_file_name("installation.json");
    let record = std::fs::read(&manifest).unwrap();
    let mut legacy: Value = serde_json::from_slice(&record).unwrap();
    for key in ["source", "channel", "version"] {
        legacy.as_object_mut().unwrap().remove(key);
    }
    std::fs::write(&manifest, serde_json::to_vec(&legacy).unwrap()).unwrap();
    assert_eq!(run(cli, "status")["cli"]["state"], "unverified");
    assert_eq!(run(&source, "status")["compatible"], true);
    std::fs::write(&manifest, record).unwrap();
    std::fs::write(&source, "replacement").unwrap();
    let stale = run(cli, "status");
    assert_eq!(stale["compatible"], false);
    assert_eq!(stale["cli"]["state"], "outdated");
    std::fs::remove_file(source).unwrap();
    assert_eq!(run(cli, "status")["cli"]["state"], "unverified");
}

#[cfg(all(unix, debug_assertions))]
#[test]
fn development_refuses_an_alias_to_release() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let release = home.join(".local/share/podcast-desktop/agent");
    std::fs::create_dir_all(&release).unwrap();
    std::os::unix::fs::symlink(&release, release.with_file_name("agent-dev")).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_podcastctl"))
        .env("HOME", home)
        .args(["agent", "install"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert_eq!(std::fs::read_dir(release).unwrap().count(), 0);
}

#[test]
fn sync_never_installs_and_missing_reference_can_be_repaired() {
    let dir = tempfile::tempdir().unwrap();
    let run = |op: &str| {
        let out = Command::new(env!("CARGO_BIN_EXE_podcastctl"))
            .env("HOME", dir.path())
            .env("USERPROFILE", dir.path())
            .args(["agent", op])
            .output()
            .unwrap();
        let reply: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert!(out.status.success(), "{reply}");
        reply["result"].clone()
    };
    assert_eq!(run("sync")["state"], "missing");
    assert_eq!(run("status")["cli"]["state"], "missing");
    let installed = run("install");
    let file = Path::new(installed["skillPath"].as_str().unwrap()).join("references/dialogue.md");
    std::fs::remove_file(&file).unwrap();
    assert_eq!(run("sync")["state"], "update");
    assert!(!file.exists());
    assert_eq!(run("install")["connected"], true);
    assert!(file.exists());
}
