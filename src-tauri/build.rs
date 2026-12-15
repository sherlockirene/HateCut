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
    // Only the tag packaging step sets this. A checkout, a PR or a
    // GITHUB_REPOSITORY value by itself cannot opt the client into updates.
    let mut updates = String::new();
    let mut components = String::new();
    let mut oss = String::new();
    let mut key = String::new();
    if setting("HATECUT_RELEASE_BUILD") == "1" {
        let channel = setting("HATECUT_RELEASE_CHANNEL");
        let internal = channel == "internal";
        assert!(internal || channel == "public", "missing release channel");
        assert_eq!(setting("GITHUB_ACTIONS"), "true");
        assert_eq!(setting("GITHUB_SERVER_URL"), "https://github.com");
        assert_eq!(setting("GITHUB_EVENT_NAME"), "push");
        assert_eq!(setting("HATECUT_REPO_FORK"), "false");
        assert_eq!(
            setting("HATECUT_REPO_PRIVATE"),
            if internal { "true" } else { "false" }
        );
        let tag = format!("refs/tags/v{}", env!("CARGO_PKG_VERSION"));
        let reference = setting("GITHUB_REF");
        assert!(
            reference == tag
                || (internal
                    && reference
                        .strip_prefix(&(tag + "-beta."))
                        .is_some_and(|v| v.parse::<u32>().is_ok_and(|n| n > 0)))
        );
        updates = setting("GITHUB_REPOSITORY");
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
    tauri_build::build()
}
