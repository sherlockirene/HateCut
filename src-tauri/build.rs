use std::env;

fn setting(name: &str) -> String {
    println!("cargo:rerun-if-env-changed={name}");
    env::var(name).unwrap_or_default()
}

fn repository(slug: &str) -> bool {
    let Some((owner, name)) = slug.split_once('/') else {
        return false;
    };
    !owner.is_empty()
        && owner.len() <= 39
        && !owner.starts_with('-')
        && !owner.ends_with('-')
        && owner
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        && !matches!(name, "" | "." | "..")
        && name.len() <= 100
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

fn updater_public_key() -> String {
    let key = setting("HATECUT_UPDATER_PUBLIC_KEY");
    assert!(
        (64..=2048).contains(&key.len())
            && key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)),
        "missing public update key"
    );
    key
}

fn main() {
    web_assets();
    println!("cargo:rustc-check-cfg=cfg(hatecut_internal)");
    println!("cargo:rustc-check-cfg=cfg(hatecut_reference_preview)");
    println!("cargo:rustc-check-cfg=cfg(hatecut_public_release)");
    println!("cargo:rustc-check-cfg=cfg(hatecut_reference_gui_check)");
    // Only explicit packaging jobs opt in. A checkout, a PR or a
    // GITHUB_REPOSITORY value by itself cannot opt the client into updates.
    let mut updates = String::new();
    let mut components = String::new();
    let mut oss = String::new();
    let mut key = String::new();
    let mut component_tag = String::new();
    let mut align_tag = String::new();
    let mut component_key = String::new();
    let mut component_prefix = String::new();
    if setting("CARGO_CFG_TARGET_OS") == "windows" && setting("HATECUT_WINDOWS_UPDATES") == "1" {
        assert_eq!(setting("CARGO_CFG_TARGET_ARCH"), "x86_64");
        assert_eq!(setting("PROFILE"), "release");
        assert_eq!(setting("GITHUB_REPOSITORY"), "sherlockirene/HateCut");
        assert_eq!(setting("GITHUB_ACTIONS"), "true");
        updates = "sherlockirene/HateCut".into();
        key = updater_public_key();
    } else if setting("HATECUT_RELEASE_BUILD") == "1" {
        let channel = setting("HATECUT_RELEASE_CHANNEL");
        let internal = channel == "internal";
        let reference_preview = channel == "reference";
        assert!(
            internal || reference_preview || channel == "public",
            "missing release channel"
        );
        assert_eq!(setting("GITHUB_ACTIONS"), "true");
        assert_eq!(setting("GITHUB_SERVER_URL"), "https://github.com");
        let event = setting("GITHUB_EVENT_NAME");
        let repo = setting("GITHUB_REPOSITORY");
        let reference_check = reference_preview
            && event == "workflow_dispatch"
            && setting("HATECUT_REFERENCE_BUILD_CHECK") == "1"
            && setting("GITHUB_WORKFLOW_REF")
                == format!(
                    "{repo}/.github/workflows/public-reference-app-build.yml@refs/heads/main"
                );
        assert!(event == "push" || reference_check);
        if reference_check && setting("HATECUT_REFERENCE_GUI_CHECK") == "1" {
            assert_eq!(repo, "sherlockirene/HateCut");
            assert_eq!(setting("GITHUB_REPOSITORY_ID"), "1498136827");
            println!("cargo:rustc-cfg=hatecut_reference_gui_check");
        }
        assert_eq!(setting("HATECUT_REPO_FORK"), "false");
        assert_eq!(
            setting("HATECUT_REPO_PRIVATE"),
            if internal { "true" } else { "false" }
        );
        let tag = format!("refs/tags/v{}", env!("CARGO_PKG_VERSION"));
        let reference = setting("GITHUB_REF");
        assert!(
            (reference == tag && !reference_preview)
                || (reference_preview
                    && setting("HATECUT_REFERENCE_PREVIEW_ENABLED") == "1"
                    && (reference == format!("{tag}-reference")
                        || (reference_check && reference == "refs/heads/main")))
                || (internal
                    && reference
                        .strip_prefix(&(tag + "-beta."))
                        .is_some_and(|v| v.parse::<u32>().is_ok_and(|n| n > 0)))
        );
        if reference_preview {
            println!("cargo:rustc-cfg=hatecut_reference_preview");
        } else if channel == "public" {
            println!("cargo:rustc-cfg=hatecut_public_release");
        }
        updates = repo;
        assert!(repository(&updates), "invalid GitHub repository");
        components = setting("HATECUT_COMPONENT_REPOSITORY");
        assert!(
            components.is_empty() || repository(&components),
            "invalid component repository"
        );
        if internal {
            println!("cargo:rustc-cfg=hatecut_internal");
            let bucket = setting("HATECUT_OSS_BUCKET");
            if !bucket.is_empty() {
                assert!(
                    bucket
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                );
                oss = format!(
                    "https://{bucket}.oss-cn-hangzhou.aliyuncs.com/podcast-desktop/releases"
                );
            }
        } else {
            if setting("HATECUT_PUBLIC_CATALOG") == "1" {
                assert_eq!(
                    components, updates,
                    "public catalog must be in the release repository"
                );
                let (var, suffix) = if setting("CARGO_CFG_TARGET_ARCH") == "aarch64" {
                    ("HATECUT_COMPONENT_TAG_ARM64", "arm64")
                } else {
                    assert_eq!(setting("CARGO_CFG_TARGET_ARCH"), "x86_64");
                    ("HATECUT_COMPONENT_TAG_X64", "x64")
                };
                component_tag = setting(var);
                align_tag = setting("HATECUT_COMPONENT_ALIGN_TAG");
                let catalog_tag = |val: &str, suffix: &str| {
                    val.starts_with('v')
                        && val.ends_with(&format!("-components-{suffix}"))
                        && val.len() < 80
                        && val
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
                };
                if component_tag == "dependencies" {
                    assert_eq!(components, "sherlockirene/HateCut");
                    assert_eq!(align_tag, component_tag);
                    component_prefix = setting("HATECUT_COMPONENT_DEPENDENCY_PREFIX");
                    assert_eq!(
                        component_prefix,
                        if reference_preview {
                            "speech-reference-0.1.0"
                        } else {
                            "speech-production-0.1.1"
                        }
                    );
                } else {
                    assert!(catalog_tag(&component_tag, suffix));
                    assert!(align_tag.is_empty() || catalog_tag(&align_tag, "common"));
                }
                component_key = setting("HATECUT_COMPONENT_PUBLIC_KEY_B64");
                assert!(
                    (128..=4096).contains(&component_key.len())
                        && component_key
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
                );
            }
            key = updater_public_key();
        }
    }
    println!("cargo:rustc-env=HATECUT_CLIENT_KEY={key}");
    println!("cargo:rustc-env=HATECUT_CLIENT_REPO={updates}");
    println!("cargo:rustc-env=HATECUT_CLIENT_COMPONENTS={components}");
    println!("cargo:rustc-env=HATECUT_CLIENT_OSS={oss}");
    println!("cargo:rustc-env=HATECUT_CLIENT_COMPONENT_TAG={component_tag}");
    println!("cargo:rustc-env=HATECUT_CLIENT_ALIGN_TAG={align_tag}");
    println!("cargo:rustc-env=HATECUT_CLIENT_COMPONENT_KEY={component_key}");
    println!("cargo:rustc-env=HATECUT_CLIENT_COMPONENT_PREFIX={component_prefix}");
    let mut speech = setting("HATECUT_APP_SPEECH_METADATA");
    let dev_requested = setting("HATECUT_DEV_REUSE") == "1";
    let dev_worker = setting("HATECUT_DEV_WORKER_METADATA");
    let dev_runtime = setting("HATECUT_DEV_RUNTIME");
    let borrowing = dev_requested
        && env::var("PROFILE").as_deref() == Ok("debug")
        && env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos")
        && updates.is_empty()
        && speech.is_empty();
    println!(
        "cargo:rustc-env=HATECUT_CLIENT_DEV_REUSE={}",
        if borrowing { "1" } else { "" }
    );
    println!(
        "cargo:rustc-env=HATECUT_CLIENT_DEV_RUNTIME={}",
        if borrowing { &dev_runtime } else { "" }
    );
    if borrowing {
        assert!(dev_worker.len() <= 4096 && !dev_worker.contains(['\r', '\n']));
        assert!(dev_runtime.len() <= 4096 && !dev_runtime.contains(['\r', '\n']));
        speech = dev_worker;
    }
    if !speech.is_empty() {
        assert!(
            borrowing || (!updates.is_empty() && setting("HATECUT_RELEASE_CHANNEL") != "internal")
        );
        assert!(speech.len() <= 4096 && !speech.contains(['\r', '\n']));
    }
    println!("cargo:rustc-env=HATECUT_CLIENT_SPEECH_METADATA={speech}");
    if setting("HATECUT_AGENT_WORKSPACE") == "1" && updates.is_empty() {
        let workspace = std::fs::canonicalize("..").unwrap();
        let home = std::env::home_dir().unwrap().canonicalize().unwrap();
        println!(
            "cargo:rustc-env=HATECUT_DEV_WORKSPACE={}",
            workspace.display()
        );
        println!("cargo:rustc-env=HATECUT_DEV_HOME={}", home.display());
    }
    let output = std::path::PathBuf::from(env::var_os("OUT_DIR").unwrap());
    for (file, from, to) in [
        ("SKILL.md", "name: podcast-edit", "name: podcast-edit-dev"),
        (
            "references/commands.md",
            "使用用户指定的 CLI，否则优先当前用户目录下的 `.local/share/podcast-desktop/agent/podcastctl`（Windows 加 .exe），再尝试 PATH。",
            "仅使用当前用户目录下的 `.local/share/podcast-desktop/agent-dev/podcastctl`（Windows 加 .exe），仅在 channel 为 development 时继续。禁止使用其他 CLI。",
        ),
    ] {
        let path = format!("../skills/podcast-edit/{file}");
        println!("cargo:rerun-if-changed={path}");
        let content = std::fs::read_to_string(path).unwrap();
        assert!(
            content.contains(from),
            "check development Skill mapping for {file}"
        );
        let content = content.replacen(from, to, 1).replacen(
            "description: ",
            "description: 仅限明确指定 HateCut 开发版时使用。",
            1,
        );
        std::fs::write(output.join(file.rsplit('/').next().unwrap()), content).unwrap();
    }
    tauri_build::build()
}

// Use the same Vite production output as the desktop. Never serve filesystem paths.
fn web_assets() {
    use std::{fmt::Write, fs, path::PathBuf};
    let dist = PathBuf::from("../dist");
    println!("cargo:rerun-if-changed=../dist");
    let mut table = String::from("match uri.path() {\n");
    if let Ok(index) = fs::read_to_string(dist.join("index.html")) {
        let html = index.replace("<html ", "<html data-remote=\"true\" ");
        writeln!(
            table,
            " \"/\" => (\"text/html; charset=utf-8\", {:?}.as_bytes()),",
            html
        )
        .unwrap();
        for item in fs::read_dir(dist.join("assets"))
            .into_iter()
            .flatten()
            .flatten()
        {
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if !item.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let mime = match name.rsplit('.').next() {
                Some("js") => "text/javascript",
                Some("css") => "text/css",
                Some("png") => "image/png",
                Some("woff2") => "font/woff2",
                _ => continue,
            };
            writeln!(
                table,
                " {:?} => ({:?},include_bytes!({:?})),",
                format!("/assets/{name}"),
                mime,
                item.path().canonicalize().unwrap()
            )
            .unwrap();
        }
    }
    if !dist.join("index.html").is_file() {
        table.push_str(
            r#" "/" => ("text/plain", b"Run pnpm run build before building the host".as_slice()),"#,
        );
    }
    table.push_str("_ => return Err(StatusCode::NOT_FOUND), }");
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("remote_assets.rs"),
        table,
    )
    .unwrap();
}
