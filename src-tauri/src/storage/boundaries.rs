use super::*;

#[test]
fn refuses_parent_traversal_even_after_missing_directory() {
    let tmp = tempfile::tempdir().unwrap();
    for root in [tmp.path().to_owned(), tmp.path().canonicalize().unwrap()] {
        // Joining onto a Windows verbatim path normalizes away ".." before check runs.
        let mut raw = root.join("missing").into_os_string();
        for component in ["..", "external"] {
            raw.push(std::path::MAIN_SEPARATOR_STR);
            raw.push(component);
        }
        let path = PathBuf::from(raw);
        assert!(
            path.components()
                .any(|c| c == std::path::Component::ParentDir)
        );
        assert_eq!(check(&path).unwrap_err().code, "STORAGE_PATH");
    }
}

#[test]
fn replaced_directory_cannot_redirect_inventory() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let folder = root.join("components");
    let outside = root.join("external");
    fs::create_dir(&folder).unwrap();
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("original"), b"keep").unwrap();
    let stamp = Stamp::new(&folder).unwrap();
    fs::remove_dir(&folder).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &folder).unwrap();
    #[cfg(windows)]
    assert!(
        Command::new("cmd.exe")
            .current_dir(&root)
            .args(["/d", "/c", "mklink", "/J", "components", "external"])
            .status()
            .unwrap()
            .success()
    );
    assert!(check(&folder.join("original")).is_err());
    assert!(stamp.verify().is_err());
    assert_eq!(fs::read(outside.join("original")).unwrap(), b"keep");
}

#[test]
fn local_inventory_is_read_only_and_scoped() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let dirs = AppDirs::local(&root, ID).unwrap();
    assert!(AppDirs::local(Path::new("relative"), ID).is_err());
    assert!(AppDirs::local(&root, "../other").is_err());
    assert!(!dirs.data.exists());
    assert_eq!(
        local_inventory(&dirs, "inspect", false).unwrap()["bytes"],
        0
    );
    assert!(!dirs.data.exists());
    fs::create_dir_all(dirs.components()).unwrap();
    fs::write(dirs.components().join("model"), b"123").unwrap();
    fs::write(root.join("external"), b"keep").unwrap();
    let view = local_inventory(&dirs, "inspect", false).unwrap();
    assert_eq!(view["bytes"], 3);
    assert_eq!(view["cleanableBytes"], 0);
    assert_eq!(view["items"][0]["group"], "locked");
    for op in [
        "inspect",
        "downloads",
        "clean",
        "models",
        "reset",
        "uninstall",
    ] {
        assert!(local_inventory(&dirs, op, true).is_err());
    }
    assert_eq!(fs::read(dirs.components().join("model")).unwrap(), b"123");
    assert_eq!(fs::read(root.join("external")).unwrap(), b"keep");
}

#[test]
fn mac_roots_preserve_each_channel() {
    let tmp = tempfile::tempdir().unwrap();
    for id in [
        "com.hatecut.desktop",
        "com.hatecut.reference",
        "com.podcasteditor.desktop",
    ] {
        let dirs = AppDirs::mac(tmp.path(), id).unwrap();
        assert_eq!(
            dirs.data,
            tmp.path().join("Library/Application Support").join(id)
        );
        assert_eq!(dirs.cache, tmp.path().join("Library/Caches").join(id));
    }
}
