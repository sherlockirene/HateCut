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

fn main() {
    println!("cargo:rustc-check-cfg=cfg(hatecut_internal)");
    println!("cargo:rustc-check-cfg=cfg(hatecut_reference_preview)");
    println!("cargo:rustc-check-cfg=cfg(hatecut_public_release)");
    println!("cargo:rustc-check-cfg=cfg(hatecut_reference_gui_check)");
    // Only the tag packaging step sets this. A checkout, a PR or a
    // GITHUB_REPOSITORY value by itself cannot opt the client into updates.
    let mut updates = String::new();
    let mut components = String::new();
    let mut oss = String::new();
    let mut key = String::new();
    let mut component_tag = String::new();
    let mut align_tag = String::new();
    let mut component_key = String::new();
    let mut component_prefix = String::new();
    if setting("HATECUT_RELEASE_BUILD") == "1" {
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
                            "speech-production-0.1.0"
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
            key = setting("HATECUT_UPDATER_PUBLIC_KEY");
            assert!(
                (64..=2048).contains(&key.len())
                    && key
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)),
                "missing public update key"
            );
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
    let speech = setting("HATECUT_APP_SPEECH_METADATA");
    if !speech.is_empty() {
        assert!(!updates.is_empty() && setting("HATECUT_RELEASE_CHANNEL") != "internal");
        assert!(speech.len() <= 4096 && !speech.contains(['\r', '\n']));
    }
    println!("cargo:rustc-env=HATECUT_CLIENT_SPEECH_METADATA={speech}");
    tauri_build::build()
}
