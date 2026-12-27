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
