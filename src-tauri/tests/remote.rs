#[test]
fn remote_requires_existing_project() {
    let result = std::process::Command::new(env!("CARGO_BIN_EXE_podcastctl"))
        .args([
            "remote",
            "serve",
            "--project",
            "missing-remote-project.sqlite",
        ])
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stdout).contains("REMOTE_PROJECT"));
}

#[test]
fn extra_projects_must_be_an_explicit_json_list() {
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(file.path(), "{}").unwrap();
    let result = std::process::Command::new(env!("CARGO_BIN_EXE_podcastctl"))
        .args(["remote", "serve", "--project", "missing.sqlite", "--input"])
        .arg(file.path())
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stdout).contains("INVALID_JSON"));
}

#[cfg(any(target_os = "macos", windows))]
#[test]
fn network_component_status_is_read_only_and_invalid_actions_fail() {
    let home = tempfile::tempdir().unwrap();
    let run = |op: &str| {
        let out = std::process::Command::new(env!("CARGO_BIN_EXE_podcastctl"))
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("LOCALAPPDATA", home.path())
            .env("APPDATA", home.path())
            .args(["remote", "cloudflare", "--mode", op])
            .output()
            .unwrap();
        serde_json::from_slice::<serde_json::Value>(&out.stdout).unwrap()
    };
    let status = run("status");
    #[cfg(target_os = "macos")]
    assert_eq!(status["result"]["installed"], false, "{status}");
    #[cfg(target_os = "macos")]
    assert_eq!(status["result"]["present"], false);
    assert!(status["result"]["bytes"].as_u64().unwrap() > 0);
    assert_eq!(run("other")["error"]["code"], "INVALID_ARGUMENT");
    assert!(!home.path().join("network").exists());
}

#[test]
fn cloudflare_requires_a_project_file_before_preparing_component() {
    let result = std::process::Command::new(env!("CARGO_BIN_EXE_podcastctl"))
        .args(["remote", "serve", "--mode", "cloudflare", "--project", "."])
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&result.stdout).contains("REMOTE_PROJECT"));
}
