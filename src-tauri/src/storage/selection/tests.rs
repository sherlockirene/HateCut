use super::*;
use std::os::unix::fs::symlink;

fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().canonicalize().unwrap();
    let components = home
        .join("Library/Application Support")
        .join(ID)
        .join("components");
    fs::create_dir_all(&components).unwrap();
    let part = components.join(format!("vad-{}.part", "c".repeat(64)));
    fs::write(&part, b"fixture").unwrap();
    (tmp, home, part)
}

fn preview(home: &Path) -> (String, Permit) {
    let mut pending = None;
    let (plan, disk) = select(
        home,
        None,
        None,
        "main".into(),
        "clean",
        false,
        vec![],
        vec!["downloads".into()],
        None,
        None,
        &mut pending,
    )
    .unwrap();
    assert!(!disk);
    assert_eq!(plan["items"].as_array().unwrap().len(), 1);
    (plan["token"].as_str().unwrap().into(), pending.unwrap())
}

fn apply(home: &Path, token: String, permit: Permit) -> Result<Value> {
    select(
        home,
        None,
        None,
        "main".into(),
        "clean",
        true,
        vec![],
        vec!["downloads".into()],
        Some(token),
        Some(permit),
        &mut None,
    )
    .map(|v| v.0)
}

#[test]
fn selection_rejects_empty_unknown_readonly_expired_and_mismatched_requests() {
    let (_tmp, home, file) = fixture();
    let (rows, _, _) = inventory(&home, None, &[]).unwrap();
    for selected in [
        vec![],
        vec!["app".into()],
        vec![file.to_string_lossy().into_owned()],
        vec!["downloads".into(), "downloads".into()],
    ] {
        assert!(chosen(rows.clone(), &selected).is_err());
    }
    let (_, p) = preview(&home);
    assert!(apply(&home, "other".into(), p).is_err());
    let (token, mut p) = preview(&home);
    p.until = Instant::now();
    assert!(apply(&home, token, p).is_err());
    assert!(file.exists());
}

#[test]
fn preview_identity_lease_and_selected_only_apply() {
    let (_tmp, home, file) = fixture();
    let dir = file.parent().unwrap();
    let unrelated = dir.join("other.part");
    fs::write(&unrelated, b"unknown").unwrap();
    let (token, p) = preview(&home);
    fs::rename(&file, dir.join("original")).unwrap();
    fs::write(&file, b"fixture").unwrap();
    assert!(apply(&home, token, p).is_err());
    let (token, p) = preview(&home);
    let _guard = optional::installer_guard(dir).unwrap();
    assert!(apply(&home, token, p).is_err());
    drop(_guard);
    assert!(file.exists());
    let (token, p) = preview(&home);
    let result = apply(&home, token, p).unwrap();
    assert_eq!(result["results"][0]["success"], true, "{result}");
    assert!(!file.exists() && unrelated.exists() && dir.join("original").exists());
}

#[test]
fn optional_shared_runtime_and_unknown_files_never_become_selection() {
    let (_tmp, home, file) = fixture();
    let dir = file.parent().unwrap();
    for (id, names) in [
        ("runtime", crate::components::names("runtime").unwrap()),
        ("vad", &["vad.onnx"][..]),
    ] {
        let leaf = format!("{id}-fixture");
        fs::write(dir.join(format!("{id}.active")), &leaf).unwrap();
        let path = dir.join(&leaf);
        fs::create_dir(&path).unwrap();
        for name in names
            .iter()
            .copied()
            .chain(["public.pem", "manifest.json", "signature"])
        {
            fs::write(path.join(name), b"not-signed").unwrap();
        }
    }
    let (rows, _, _) = inventory(&home, None, &[]).unwrap();
    assert!(chosen(rows, &["runtime".into()]).is_err());
    let usage = File::open(dir).unwrap();
    usage.lock_shared().unwrap();
    assert!(optional::exclusive_use(dir).is_err());
    drop(usage);
    assert!(optional::exclusive_use(dir).is_ok());
    let result = select(
        &home,
        None,
        None,
        "main".into(),
        "clean",
        false,
        vec![],
        vec!["vad".into()],
        None,
        None,
        &mut None,
    );
    assert!(result.is_err(), "unverified component");
    fs::write(dir.join("vad-fixture/custom"), b"unknown").unwrap();
    let (rows, _, _) = inventory(&home, None, &[]).unwrap();
    assert!(chosen(rows, &["vad".into()]).is_err());
    assert!(file.exists() && dir.join("vad.active").exists());
}

#[test]
fn only_matched_disk_cache_is_offered_never_removed_by_path() {
    let (_tmp, home, _) = fixture();
    for scope in [ID, "podcast-desktop"] {
        let dir = home
            .join("Library/Caches")
            .join(scope)
            .join("WebKit/NetworkCache");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("body"), b"demo").unwrap();
    }
    let (rows, _, _) = inventory(&home, Some(ID), &[]).unwrap();
    let current = format!("disk:{ID}");
    assert!(chosen(rows.clone(), &["disk:podcast-desktop".into()]).is_err());
    let selection = chosen(rows, &[current]).unwrap();
    assert!(execute(&selection, &home, None, None).is_err());
    assert!(execute(&selection, &home, None, Some(ID)).unwrap().0);
    assert!(selection[0].paths[0].join("body").is_file());
}

#[test]
fn result_keeps_each_item_status_after_file_or_webkit_failure() {
    let (_tmp, _home, file) = fixture();
    let row = |id: &str, target| Row::info(id, id, "", vec![], 1).offer(target);
    let rows = vec![
        row(
            "downloads",
            Target::Downloads(vec![Stamp::ordinary(&file).unwrap()]),
        ),
        row(
            "failed",
            Target::Downloads(vec![Stamp::ordinary(&file).unwrap()]),
        ),
        row(
            "disk:demo",
            Target::Disk("demo".into(), Stamp::new(file.parent().unwrap()).unwrap()),
        ),
    ];
    let mut result = json!({"results":outcomes(&rows,apply_row)});
    disk_error(&mut result, "system pending".into());
    let statuses = &result["results"];
    assert_eq!(statuses[0]["success"], true);
    assert_eq!(statuses[1]["success"], false);
    assert_eq!(statuses[2]["success"], false);
    assert_eq!(statuses[2]["message"], "system pending");
}

#[test]
fn redirected_parent_after_preview_does_not_follow_links() {
    let (tmp, home, file) = fixture();
    let (token, p) = preview(&home);
    let elsewhere = tmp.path().join("keeper");
    let dir = file.parent().unwrap();
    fs::rename(dir, &elsewhere).unwrap();
    symlink(&elsewhere, dir).unwrap();
    assert!(apply(&home, token, p).is_err());
    assert!(file.exists());
}

#[test]
fn known_project_rechecks_source_and_guard_before_cache_only_removal() {
    use crate::{live::Store, pcm_cache};
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().canonicalize().unwrap();
    let db = home.join("demo.podedit");
    let audio = home.join("fixture.wav");
    assert!(
        Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=f=440:r=48000:d=0.2"
            ])
            .arg(&audio)
            .status()
            .unwrap()
            .success()
    );
    let store = Store::create_empty(&db).unwrap();
    store.add_asset(&audio, None).unwrap();
    let root = pcm_cache::directory(&db);
    fs::create_dir_all(&root).unwrap();
    let guard = File::create(root.join("guard")).unwrap();
    let cache = root.join(format!("{}.peaks", "a".repeat(64)));
    let user = root.join("decode-personal.wav");
    fs::write(&cache, b"generated").unwrap();
    fs::write(&user, b"keep").unwrap();
    let id = register_project(&db).unwrap();
    let query = || projects::rows(std::slice::from_ref(&id), &home, None).unwrap();
    let rows = query();
    assert_eq!(rows[0].group, "clear", "{rows:?}");
    guard.lock_shared().unwrap();
    assert!(execute(&rows, &home, None, None).is_err());
    drop(guard);
    let orphan = audio.with_extension("away");
    fs::rename(&audio, &orphan).unwrap();
    assert_eq!(query()[0].group, "locked");
    assert!(execute(&rows, &home, None, None).is_err());
    fs::rename(&orphan, &audio).unwrap();
    assert!(cache.exists());
    let rows = query();
    let (_, results) = execute(&rows, &home, None, None).unwrap();
    assert_eq!(results[0]["success"], true);
    assert!(!cache.exists() && audio.exists() && user.exists() && db.exists());
}

#[test]
fn python_environment_and_native_registry_are_separate_locked_rows() {
    let (_tmp, home, part) = fixture();
    let components = part.parent().unwrap();
    let python = components.parent().unwrap().join("speech");
    let registry = components.join("native-profiles/example");
    fs::create_dir_all(&python).unwrap();
    fs::create_dir_all(&registry).unwrap();
    fs::write(python.join("pyvenv.cfg"), "test").unwrap();
    fs::write(registry.join("manifest.json"), "{}").unwrap();
    let (rows, _, _) = inventory(&home, None, &[]).unwrap();
    for (name, bytes) in [("Python 语音环境", 4), ("独立原生语音方案", 2)] {
        let row = rows.iter().find(|r| r.name == name).unwrap();
        assert_eq!(row.group, "locked");
        assert!(matches!(row.target, Target::Locked));
        assert_eq!(row.bytes, bytes);
    }
    assert!(chosen(rows, &["native-profiles".into()]).is_err());
}

const REFERENCE_ID: &str = "com.hatecut.reference";
const PUBLIC_ID: &str = "com.hatecut.desktop";

fn put(root: &Path, f: &str, data: &[u8]) -> PathBuf {
    let p = root.join(f);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(&p, data).unwrap();
    p
}

fn scoped_inspect(home: &Path, id: &str, known: Vec<String>) -> Value {
    select(
        home,
        Some(id),
        Some(id),
        "main".into(),
        "inspect",
        false,
        known,
        vec![],
        None,
        None,
        &mut None,
    )
    .unwrap()
    .0
}

#[test]
fn both_installed_scopes_account_only_owned_roots_and_dedup_runtime_capsules() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    for id in [
        REFERENCE_ID,
        PUBLIC_ID,
        "com.podcasteditor.desktop",
        "podcast-desktop",
    ] {
        let installed = home.join("Library/Application Support").join(id);
        let active = if crate::components::worker_bundle::ENABLED {
            "runtime-libs-v1"
        } else {
            "runtime"
        };
        let active_path = format!("components/{active}-sample");
        put(
            &installed,
            &format!("components/{active}.active"),
            format!("{active}-sample").as_bytes(),
        );
        for tool in crate::components::names("runtime").unwrap() {
            put(&installed, &format!("{active_path}/{tool}"), b"lib");
        }
        let library = installed.join(&active_path).join("libonnxruntime.dylib");
        let capsule = installed.join("components/speech-programs-v1/speech");
        fs::create_dir_all(&capsule).unwrap();
        fs::hard_link(library, capsule.join("libonnxruntime.dylib")).unwrap();
        put(
            &installed,
            &format!("components/runtime-libs-v1-{}.part", "a".repeat(64)),
            b"part",
        );
        put(
            &home,
            &format!("Library/Caches/{id}/WebKit/NetworkCache/cache"),
            b"web",
        );
        put(
            &home,
            &format!("Library/WebKit/{id}/WebsiteData/records"),
            b"keep",
        );
    }
    put(&home, ".agents/skills/podcast-edit/SKILL.md", b"shared");
    put(&home, ".config/podcast-desktop/speech.json", b"legacy-pref");
    for id in [REFERENCE_ID, PUBLIC_ID] {
        let plan = scoped_inspect(&home, id, vec![]);
        assert_eq!(plan["scoped"], true);
        assert_eq!(plan["cleanableBytes"], 7);
        assert_eq!(plan["projectBytes"], 0);
        let expected: usize = 3 * crate::components::names("runtime").unwrap().len()
            + if crate::components::worker_bundle::ENABLED {
                "runtime-libs-v1-sample".len()
            } else {
                "runtime-sample".len()
            }
            + 4
            + 3
            + 4;
        assert_eq!(plan["bytes"], expected, "{plan}");
        let list = plan["items"].as_array().unwrap();
        assert!(
            list.iter()
                .any(|r| r["id"] == "runtime" && r["group"] == "locked")
        );
        assert!(
            list.iter()
                .any(|r| r["id"] == "shared" && r["group"] == "locked" && r["bytes"] == 0)
        );
        assert!(
            list.iter()
                .any(|r| r["id"] == format!("disk:{id}") && r["group"] == "clear")
        );
        for row in list {
            for path in row["paths"].as_array().unwrap() {
                assert!(path.as_str().unwrap().split('/').any(|s| s == id));
            }
        }
        for op in ["reset", "uninstall", "models"] {
            assert_eq!(
                scoped::run(&home, id, op, true).unwrap_err().code,
                "STORAGE_SCOPE"
            );
        }
    }
}

#[test]
fn scoped_download_confirmation_rechecks_lock_and_preserves_every_other_root() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let paths: Vec<_> = [REFERENCE_ID, PUBLIC_ID, "com.podcasteditor.desktop"]
        .iter()
        .map(|id| {
            put(
                &home,
                &format!(
                    "Library/Application Support/{id}/components/runtime-libs-v1-{}.part",
                    "b".repeat(64)
                ),
                b"test",
            )
        })
        .collect();
    let namespace = Some(REFERENCE_ID);
    let check = |apply, token, approval, pending: &mut Option<Permit>| {
        select(
            &home,
            namespace,
            namespace,
            "main".into(),
            "clean",
            apply,
            vec![],
            vec!["downloads".into()],
            token,
            approval,
            pending,
        )
    };
    let mut pending = None;
    let preview = check(false, None, None, &mut pending).unwrap().0;
    let token = preview["token"].as_str().unwrap().to_owned();
    let hold = optional::installer_guard(paths[0].parent().unwrap()).unwrap();
    assert!(check(true, Some(token), pending.take(), &mut pending).is_err());
    assert!(paths.iter().all(|path| path.is_file()));
    drop(hold);
    let preview = check(false, None, None, &mut pending).unwrap().0;
    let token = preview["token"].as_str().unwrap().to_owned();
    let out = check(true, Some(token), pending.take(), &mut pending)
        .unwrap()
        .0;
    assert_eq!(out["results"][0]["success"], true);
    assert!(!paths[0].exists() && paths[1..].iter().all(|path| path.is_file()));
}

#[test]
fn scoped_external_cache_uses_known_project_once_and_does_not_write_the_project() {
    use crate::{live::Store, pcm_cache};
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let data = put(
        &home,
        &format!("Library/Application Support/{PUBLIC_ID}/settings"),
        b"prefs",
    );
    let db = home.join("demo.podedit");
    let audio = home.join("fixture.wav");
    let mut wav = b"RIFF".to_vec();
    let samples = vec![0; 9600];
    wav.extend((36u32 + samples.len() as u32).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(48_000u32.to_le_bytes());
    wav.extend(96_000u32.to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend((samples.len() as u32).to_le_bytes());
    wav.extend(samples);
    fs::write(&audio, wav).unwrap();
    let store = Store::create_empty(&db).unwrap();
    store.add_asset(&audio, None).unwrap();
    drop(store);
    let root = pcm_cache::directory(&db);
    let guard_path = put(&root, "guard", b"");
    let cache = put(&root, &format!("{}.peaks", "a".repeat(64)), b"generated");
    let unknown = put(&root, "unknown.txt", b"keep");
    let outside = put(&home, "unregistered.podedit", b"untouched");
    let forbidden = put(
        &home,
        "Library/Application Support/com.podcasteditor.desktop/linked.podedit",
        b"never inspect",
    );
    let forbidden_cache = put(
        &pcm_cache::directory(&forbidden),
        &format!("{}.peaks", "c".repeat(64)),
        b"old-cache",
    );
    let key = register_project(&db).unwrap();
    let forbidden_key = register_project(&forbidden).unwrap();
    let known = vec![key.clone(), key.clone(), forbidden_key];
    let plan = scoped_inspect(&home, PUBLIC_ID, known.clone());
    assert_eq!(
        (plan["bytes"].as_u64(), plan["projectBytes"].as_u64()),
        (Some(5), Some(9))
    );
    let run = |apply, token, approval, pending: &mut Option<Permit>| {
        select(
            &home,
            Some(PUBLIC_ID),
            None,
            "main".into(),
            "clean",
            apply,
            known.clone(),
            vec![key.clone()],
            token,
            approval,
            pending,
        )
    };
    let mut pending = None;
    let token = run(false, None, None, &mut pending).unwrap().0["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let guard = File::open(&guard_path).unwrap();
    guard.lock_shared().unwrap();
    assert!(run(true, Some(token), pending.take(), &mut pending).is_err());
    drop(guard);
    let speech = File::create(db.with_extension("speech.lock")).unwrap();
    speech.lock().unwrap();
    let locked = scoped_inspect(&home, PUBLIC_ID, known.clone());
    assert_eq!(locked["projectBytes"], 9);
    assert_eq!(locked["cleanableBytes"], 0);
    assert!(run(false, None, None, &mut pending).is_err());
    drop(speech);
    let work = crate::project::background::open(&db, "main").unwrap();
    let ticket = crate::project::background::acquire(&db, "main", work).unwrap();
    crate::project::background::leave(&db, "main", work, false).unwrap();
    assert!(run(false, None, None, &mut pending).is_err());
    assert!(
        !ticket.stopped(),
        "checking storage must not cancel the ongoing job"
    );
    drop(ticket);
    let token = run(false, None, None, &mut pending).unwrap().0["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let before = fs::read(&db).unwrap();
    let out = run(true, Some(token), pending.take(), &mut pending)
        .unwrap()
        .0;
    assert_eq!(out["results"][0]["success"], true);
    assert_eq!(fs::read(db).unwrap(), before);
    assert!(!cache.exists());
    for p in [audio, unknown, guard_path, data, outside, forbidden_cache] {
        assert!(p.is_file());
    }
}

#[test]
fn scoped_inventory_and_apply_never_follow_another_apps_root() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().canonicalize().unwrap();
    let old = home.join("Library/Application Support/com.podcasteditor.desktop");
    let sentinel = put(
        &old,
        &format!("components/align-{}.part", "e".repeat(64)),
        b"keep",
    );
    let reference = home.join("Library/Application Support").join(REFERENCE_ID);
    symlink(&old, &reference).unwrap();
    assert_eq!(
        scoped::run(&home, REFERENCE_ID, "inspect", false)
            .unwrap_err()
            .code,
        "STORAGE_PATH"
    );
    assert_eq!(
        scoped::run(&home, REFERENCE_ID, "downloads", true)
            .unwrap_err()
            .code,
        "STORAGE_PATH"
    );
    assert_eq!(fs::read(&sentinel).unwrap(), b"keep");
}
