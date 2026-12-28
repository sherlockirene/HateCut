#[path = "support/agent_paths.rs"]
mod agent_paths;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{fs, path::Path, process::Command};

fn run(home: &Path, args: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_podcastctl"))
        .env("HOME", home)
        .env("USERPROFILE", home)
        .args(["agent"])
        .args(args)
        .output()
        .unwrap();
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(output.status.success(), reply["ok"] == true, "{reply}");
    reply
}

fn status(home: &Path) -> Value {
    let reply = run(home, &["skill-status"]);
    assert_eq!(reply["ok"], true, "{reply}");
    reply["result"].clone()
}

#[test]
fn version_check_update_and_restore_respect_known_bytes_and_keep_a_backup() {
    let profile = tempfile::tempdir().unwrap();
    let home = profile.path();
    let missing = status(home);
    assert_eq!(missing["state"], "missing");
    assert_eq!(missing["canOpen"], false);
    assert_eq!(fs::read_dir(home).unwrap().count(), 0);
    assert_eq!(
        run(home, &["skill-open"])["error"]["code"],
        "AGENT_SKILL_MISSING"
    );
    assert!(!home.join(agent_paths::path(".agents/skills")).exists());
    fs::create_dir_all(home.join(agent_paths::path(".agents/skills/synthetic-other-skill")))
        .unwrap();
    let already_has_directory = status(home);
    assert_eq!(already_has_directory["state"], "missing");
    assert_eq!(already_has_directory["canOpen"], true);
    assert!(
        !home
            .join(agent_paths::path(".agents/skills/podcast-edit"))
            .exists()
    );
    let result = run(
        home,
        &[
            "install",
            "--id",
            already_has_directory["ticket"].as_str().unwrap(),
        ],
    );
    assert_eq!(result["ok"], true, "{result}");
    assert_eq!(result["result"]["compatible"], true);
    let current = status(home);
    let version = current["bundledVersion"].as_str().unwrap();
    assert_eq!(current["state"], "current");
    assert_eq!(current["installedVersion"], version);
    assert_eq!(current["canOpen"], true);
    let refresh = run(
        home,
        &["install", "--id", current["ticket"].as_str().unwrap()],
    );
    assert_eq!(refresh["result"]["connected"], true, "{refresh}");
    let managed = home.join(agent_paths::path(".local/share/podcast-desktop/agent"));
    let skill = home.join(agent_paths::path(".agents/skills/podcast-edit"));
    let entry = skill.join("SKILL.md");
    let source = fs::read_to_string(&entry).unwrap();
    let manifest = managed.join("installation.json");
    let record: Value = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
    let mut old = record.clone();
    old.as_object_mut().unwrap().remove("skillVersion");
    fs::write(&manifest, old.to_string()).unwrap();
    assert_eq!(status(home)["state"], "unrecorded");
    assert_eq!(status(home)["installedVersion"], Value::Null);
    assert_eq!(fs::read_to_string(&manifest).unwrap(), old.to_string());

    let earlier = source.replace(&format!("version: \"{version}\""), "version: \"0.1.0\"");
    assert_ne!(source, earlier);
    fs::write(&entry, &earlier).unwrap();
    old["skillVersion"] = "0.1.0".into();
    old["skill"]["SKILL.md"] =
        serde_json::json!(<[u8; 32]>::from(Sha256::digest(earlier.as_bytes())));
    fs::write(&manifest, old.to_string()).unwrap();
    let update = status(home);
    assert_eq!(update["state"], "update");
    assert_eq!(
        run(
            home,
            &["install", "--id", update["ticket"].as_str().unwrap()]
        )["ok"],
        true
    );
    assert_eq!(fs::read_to_string(&entry).unwrap(), source);

    let changes = skill.join("references/dialogue.md");
    let builtin = fs::read(&changes).unwrap();
    fs::write(&changes, "合成的本机修改").unwrap();
    fs::write(skill.join("my-notes.md"), "额外文件").unwrap();
    let modified = status(home);
    assert_eq!(modified["state"], "modified");
    assert_eq!(modified["canOpen"], true);
    let stale = modified["ticket"].as_str().unwrap();
    fs::write(&changes, "合成修改再次变化").unwrap();
    assert_eq!(
        run(home, &["skill-restore", "--id", stale])["error"]["code"],
        "CONFIRM_REQUIRED"
    );
    assert_eq!(
        run(home, &["skill-restore", "--apply", "--id", stale])["error"]["code"],
        "AGENT_SKILL_CHANGED"
    );
    assert!(!managed.join("skill-backups").exists());
    assert_eq!(fs::read_to_string(&changes).unwrap(), "合成修改再次变化");
    let fresh = status(home);
    let restored = run(
        home,
        &[
            "skill-restore",
            "--apply",
            "--id",
            fresh["ticket"].as_str().unwrap(),
        ],
    );
    assert_eq!(restored["ok"], true, "{restored}");
    assert_eq!(restored["result"]["status"]["state"], "current");
    let backup = Path::new(restored["result"]["backupPath"].as_str().unwrap());
    assert!(backup.starts_with(managed.canonicalize().unwrap().join("skill-backups")));
    assert!(!backup.starts_with(&skill));
    assert_eq!(
        fs::read_to_string(backup.join("references/dialogue.md")).unwrap(),
        "合成修改再次变化"
    );
    assert_eq!(
        fs::read_to_string(skill.join("my-notes.md")).unwrap(),
        "额外文件"
    );
    assert_eq!(fs::read(&changes).unwrap(), builtin);

    let newer = source.replace(&format!("version: \"{version}\""), "version: \"99.0.0\"");
    fs::write(&entry, &newer).unwrap();
    let observed = status(home);
    assert_eq!(observed["state"], "newer");
    assert_eq!(
        run(home, &["install"])["error"]["code"],
        "AGENT_SKILL_CHANGED"
    );
    assert_eq!(
        run(
            home,
            &[
                "skill-restore",
                "--apply",
                "--id",
                observed["ticket"].as_str().unwrap()
            ]
        )["error"]["code"],
        "AGENT_SKILL_CHANGED"
    );
    assert_eq!(fs::read_to_string(entry).unwrap(), newer);
}

#[cfg(unix)]
#[test]
fn linked_skill_parent_or_entry_is_not_read_opened_or_replaced() {
    let profile = tempfile::tempdir().unwrap();
    let home = profile.path();
    let external = tempfile::tempdir().unwrap();
    let fake = external
        .path()
        .join(agent_paths::path("skills/podcast-edit"));
    fs::create_dir_all(&fake).unwrap();
    fs::write(fake.join("SKILL.md"), "外部文件不应被访问").unwrap();
    fs::create_dir_all(home.join(agent_paths::path(".agents")).parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(external.path(), home.join(agent_paths::path(".agents"))).unwrap();
    for args in [
        &["skill-status"][..],
        &["skill-open"],
        &["install"],
        &["skill-restore", "--apply", "--id", "anything"],
    ] {
        assert_eq!(run(home, args)["error"]["code"], "AGENT_INSTALL_CONFLICT");
    }
    assert_eq!(
        fs::read_to_string(fake.join("SKILL.md")).unwrap(),
        "外部文件不应被访问"
    );
    fs::remove_file(home.join(agent_paths::path(".agents"))).unwrap();
    let local = home.join(agent_paths::path(".agents/skills/podcast-edit"));
    fs::create_dir_all(&local).unwrap();
    std::os::unix::fs::symlink(fake.join("SKILL.md"), local.join("SKILL.md")).unwrap();
    let unsafe_child = status(home);
    assert_eq!(unsafe_child["state"], "unrecorded");
    assert_eq!(unsafe_child["canOpen"], true);
    assert_eq!(unsafe_child["ticket"], "");
    assert_eq!(
        run(home, &["install"])["error"]["code"],
        "AGENT_INSTALL_CONFLICT"
    );
}

#[test]
fn legacy_install_requires_matching_record_and_fresh_ticket() {
    let profile = tempfile::tempdir().unwrap();
    let home = profile.path();
    assert_eq!(run(home, &["install"])["ok"], true);
    let manifest = home.join(agent_paths::path(
        ".local/share/podcast-desktop/agent/installation.json",
    ));
    let entry = home.join(agent_paths::path(".agents/skills/podcast-edit/SKILL.md"));
    let mut record: Value = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
    record.as_object_mut().unwrap().remove("skillVersion");
    fs::remove_file(&manifest).unwrap();
    assert_eq!(status(home)["canMigrate"], false);
    fs::write(&manifest, record.to_string()).unwrap();
    let legacy = status(home);
    assert_eq!(legacy["canMigrate"], true);
    let args = ["install", "--id", legacy["ticket"].as_str().unwrap()];
    let original = fs::read(&entry).unwrap();
    fs::write(&entry, "本机修改").unwrap();
    assert_eq!(status(home)["canMigrate"], false);
    assert_eq!(run(home, &args)["error"]["code"], "AGENT_SKILL_CHANGED");
    assert_eq!(fs::read_to_string(&entry).unwrap(), "本机修改");
    fs::write(&entry, original).unwrap();
    assert_eq!(run(home, &args)["ok"], true);
    assert_eq!(status(home)["state"], "current");
}
