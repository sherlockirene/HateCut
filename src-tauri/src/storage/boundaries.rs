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
    #[cfg(windows)]
    assert!(open_regular(&folder.join("original"), fs::File::options().read(true)).is_err());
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

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn cache_cleanup_rejects_replacements_and_multiple_links() {
    use super::selection::Stamp;
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().canonicalize().unwrap();
    let file = dir.join("缓存.bin");
    fs::write(&file, b"data").unwrap();
    let original = Stamp::ordinary(&file).unwrap();
    let backup = dir.join("original");
    fs::rename(&file, &backup).unwrap();
    fs::write(&file, b"keep").unwrap();
    assert!(original.unlink().is_err());
    assert_eq!(fs::read(&file).unwrap(), b"keep");
    let link = dir.join("copy");
    fs::hard_link(&file, &link).unwrap();
    assert!(Stamp::ordinary(&file).is_err());
    fs::remove_file(link).unwrap();
    Stamp::ordinary(&file).unwrap().unlink().unwrap();
    assert!(!file.exists());
    assert_eq!(fs::read(backup).unwrap(), b"data");
}

#[cfg(windows)]
#[test]
fn windows_project_cache_requires_preview_and_preserves_originals() {
    use crate::{live::Store, pcm_cache};
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let db = home.join("外部工程.podedit");
    let audio = home.join("录音.flac");
    fs::copy("resources/intro-demo/recording.flac", &audio).unwrap();
    let store = Store::create_empty(&db).unwrap();
    store.add_asset(&audio, None).unwrap();
    drop(store);
    let cache = pcm_cache::directory(&db);
    fs::create_dir_all(&cache).unwrap();
    fs::write(cache.join("guard"), []).unwrap();
    let peaks = cache.join(format!("{}.peaks", "a".repeat(64)));
    fs::write(&peaks, b"generated").unwrap();
    fs::write(cache.join("keep.txt"), b"keep").unwrap();
    let id = register_project(&db).unwrap();
    let clean = |apply, token, approval, pending: &mut Option<selection::Permit>| {
        selection::select(
            &home,
            Some(ID),
            None,
            "main".into(),
            "clean",
            apply,
            vec![id.clone()],
            vec![id.clone()],
            token,
            approval,
            pending,
        )
    };
    assert!(clean(true, None, None, &mut None).is_err());
    let mut pending = None;
    let (preview, _) = clean(false, None, None, &mut pending).unwrap();
    assert!(peaks.exists());
    let (result, _) = clean(
        true,
        Some(preview["token"].as_str().unwrap().into()),
        pending.take(),
        &mut pending,
    )
    .unwrap();
    assert_eq!(result["results"][0]["success"], true, "{result}");
    assert!(!peaks.exists() && db.exists() && audio.exists() && cache.join("keep.txt").exists());
}

#[test]
fn windows_download_cleanup_checks_identity_and_install_lock() {
    let tmp = tempfile::tempdir().unwrap();
    let dirs = AppDirs::local(&tmp.path().canonicalize().unwrap(), ID).unwrap();
    let dir = dirs.components().join("windows-speech");
    fs::create_dir_all(&dir).unwrap();
    let part = dir
        .join("win-speech-4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2.part");
    let unknown = dir.join(format!("win-speech-{}.part", "0".repeat(64)));
    fs::write(&unknown, b"keep").unwrap();
    fs::write(&part, b"old").unwrap();
    let view = local_inventory(&dirs, "inspect", false).unwrap();
    assert_eq!(view["bytes"], 7);
    assert_eq!(view["items"][0]["bytes"], 4);
    assert_eq!(view["cleanableBytes"], 3);
}

#[test]
fn windows_download_confirmation_rejects_busy_replaced_and_linked_files() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let part = crate::components::windows::download_paths(&dir)
        .unwrap()
        .remove(0);
    fs::write(&part, b"one").unwrap();
    let run = |apply, token| optional::windows_downloads(&dir, apply, token);
    let preview = run(false, None).unwrap();
    let token = preview["token"].as_str();
    assert!(token.is_some());
    assert!(run(true, None).is_err());
    let lock = optional::installer_guard(&dir).unwrap();
    assert_eq!(run(true, token).unwrap_err().code, "STORAGE_BUSY");
    assert_eq!(
        optional::windows_row(&dir).unwrap().unwrap().group,
        "locked"
    );
    drop(lock);
    let old = dir.join("old");
    fs::rename(&part, &old).unwrap();
    fs::write(&part, b"two").unwrap();
    assert_eq!(run(true, token).unwrap_err().code, "STORAGE_CHANGED");
    assert_eq!(fs::read(&part).unwrap(), b"two");
    let next = run(false, None).unwrap();
    optional::windows_downloads(&dir, true, next["token"].as_str()).unwrap();
    assert!(!part.exists());
    fs::hard_link(&old, &part).unwrap();
    assert!(run(true, token).is_err());
    assert_eq!(fs::read(&old).unwrap(), b"one");
}

#[cfg(windows)]
#[test]
fn windows_regular_handles_support_long_paths_and_reject_aliases() {
    use std::{fs::File, os::windows::fs::OpenOptionsExt};
    let tmp = tempfile::tempdir().unwrap();
    let mut dir = tmp.path().canonicalize().unwrap();
    for _ in 0..12 {
        dir.push("中文 项目 long directory 123456");
    }
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("录音 缓存");
    fs::write(&path, b"keep").unwrap();
    let open = || open_regular(&path, File::options().read(true));
    assert!(open().is_ok());
    let held = File::options()
        .read(true)
        .share_mode(0)
        .open(&path)
        .unwrap();
    assert!(open().is_err());
    drop(held);
    let original = fs::metadata(&path).unwrap().permissions();
    let mut readonly = original.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&path, readonly).unwrap();
    assert!(open().is_ok());
    assert!(open_regular(&path, File::options().write(true)).is_err());
    fs::set_permissions(&path, original).unwrap();
    fs::hard_link(&path, dir.join("别名")).unwrap();
    assert!(open().is_err());
    assert_eq!(fs::read(&path).unwrap(), b"keep");
}
