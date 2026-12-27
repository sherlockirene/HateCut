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
