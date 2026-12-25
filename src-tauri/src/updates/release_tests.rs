use super::*;

#[test]
fn selects_newest_matching_published_update() {
    let item = |tag: &str, arch: &str, draft: bool| json!({"draft":draft,"tag_name":format!("v{tag}"),"assets":[{"name":format!("podcast-update-{}-{arch}.zip",tag.split('-').next().unwrap()),"size":234}]});
    let items = json!([
        item("9.0.1", ARCH, true),
        item("9.0.0", "other", false),
        item("2.0.0-beta.1", ARCH, false),
        item("1.0.0", ARCH, false)
    ]);
    let r = github_release(&items, GithubTrack::Internal).unwrap();
    let public = github_release(&items, GithubTrack::Stable).unwrap();
    assert_eq!(public.info["version"], "1.0.0");
    assert_eq!(
        public.package.unwrap()["name"],
        format!("podcast-update-1.0.0-{ARCH}.zip")
    );
    let mut prerelease = item("3.0.0", ARCH, false);
    prerelease["prerelease"] = json!(true);
    assert_eq!(
        github_release(&json!([prerelease]), GithubTrack::Stable)
            .unwrap()
            .info["available"],
        false
    );
    assert_eq!(r.info["version"], "2.0.0");
    assert_eq!(r.info["automatic"], true);
    assert_eq!(
        github_release(&json!([item(CURRENT, ARCH, false)]), GithubTrack::Stable)
            .unwrap()
            .info["available"],
        false
    );
}

#[test]
fn reference_updates_only_use_normal_signed_reference_app_assets() {
    let item = |tag: &str, pre: bool, draft: bool, arch: &str| {
        let version = tag.split('-').next().unwrap();
        json!({"draft": draft, "prerelease": pre, "tag_name": format!("v{tag}"),
               "assets": [{"name": format!("podcast-update-{version}-{arch}.zip"), "size":234}]})
    };
    let rows = json!([
        item("8.0.0", false, false, ARCH),
        item("9.0.0-reference", false, false, ARCH),
        item("9.4.0-beta.1", true, false, ARCH),
        item("9.6.0-components-arm64", true, false, ARCH),
        item("9.7.0-reference", true, true, ARCH),
        item("9.8.0-reference", true, false, "unsupported"),
        item("9.9.0-reference+alternate", true, false, ARCH),
        item("2.0.0-reference", true, false, ARCH),
    ]);
    let actual = github_release(&rows, GithubTrack::Reference).unwrap();
    assert_eq!(actual.info["version"], "2.0.0");
    assert_eq!(actual.package.unwrap()["tag"], "v2.0.0-reference");
    assert_eq!(
        github_release(&rows, GithubTrack::Stable).unwrap().info["version"],
        "8.0.0"
    );
    assert_eq!(
        github_release(
            &json!([item(&format!("{CURRENT}-reference"), true, false, ARCH)]),
            GithubTrack::Reference
        )
        .unwrap()
        .info["available"],
        false
    );
}

#[test]
fn windows_release_requires_a_complete_new_stable_pair() {
    let item = |v: &str| {
        let name = format!("HateCut_{v}_x64-setup.exe");
        json!({"tag_name":format!("v{v}"),"draft":false,"prerelease":false,
            "assets":[{"name":name,"size":2048},{"name":format!("{name}.sig"),"size":400}]})
    };
    let mut unsigned = item("4.0.0");
    unsigned["assets"][1]["name"] = json!("wrong.sig");
    let mut preview = item("5.0.0");
    preview["prerelease"] = json!(true);
    let mut draft = item("6.0.0");
    draft["draft"] = json!(true);
    let mut legacy = item("7.0.0");
    legacy["tag_name"] = json!("windows-v7.0.0");
    let mut items = json!([
        item(CURRENT),
        item("0.0.0"),
        unsigned,
        preview,
        draft,
        legacy,
        item("8.0.0-beta.1"),
        item("9.0.0+test"),
        item("65536.0.0")
    ]);
    let select = |items: &Value| github_release(items, GithubTrack::Windows).unwrap();
    assert_eq!(select(&items).info["available"], false);
    items
        .as_array_mut()
        .unwrap()
        .extend([item("2.10.0"), item("2.9.0")]);
    let release = select(&items);
    assert_eq!(release.info["channel"], "windows");
    assert_eq!(release.info["version"], "2.10.0");
    assert_eq!(
        release.package.unwrap()["name"],
        "HateCut_2.10.0_x64-setup.exe"
    );
    assert_eq!(
        github_release(&items, GithubTrack::Stable).unwrap().info["available"],
        false
    );
}

#[test]
fn windows_signature_binds_installer_and_version() {
    // Tauri signer fixture, generated with a disposable key.
    let key = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDU0MzI0NTQ3Q0FGQTBEMzMKUldRekRmcktSMFV5VkhnNG1KRnVxMnJ0b2ZyeXRZd2htclRFNHU4UE0vMXRTQjA3RWZSdlQwVFkK";
    let raw = json!({"version":"2.10.0","signature":"dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRekRmcktSMFV5Vk1sbEo0Vk91YVNFVDBLdHhoUTNnV2tIbDBSL0lUeXVaUHlTSHZhbGJZRjArVWlOVXN0SkFNOEhFL2VkRHE4ZEw3Qm4wNUhZNlN1b3daVExDRGFyWFE4PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTM2MzAwCWZpbGU6SGF0ZUN1dF8yLjEwLjBfeDY0LXNldHVwLmV4ZQl2ZXJzaW9uOjIuMTAuMAovNVVaQkRudjBORmFDWUZTRkdrVHlCU2VtTXN0VDFmMUp1RnZFNm5PSUQ3b0x6TmJmYnQwOEpKcU80eVpzU1l5MVpsV2FPa2dqbndrOTErZ0FFR0NEdz09Cg=="});
    let name = "HateCut_2.10.0_x64-setup.exe";
    verify_named(b"MZfixture", &raw, key, name).unwrap();
    assert!(verify(b"MZfixture", &raw, key).is_err());
    assert!(verify_named(b"MZfixture!", &raw, key, name).is_err());
    assert!(verify_named(b"MZfixture", &raw, &public_key(), name).is_err());
    let mut wrong = raw;
    wrong["version"] = json!("2.11.0");
    assert!(verify_named(b"MZfixture", &wrong, key, name).is_err());
}

#[test]
fn same_stable_release_selects_native_package() {
    let mac = format!("podcast-update-3.0.0-{ARCH}.zip");
    let win = "HateCut_3.0.0_x64-setup.exe";
    let items = json!([{"tag_name":"v3.0.0","draft":false,"prerelease":false,
        "body":"- Shared notes","assets":[{"name":mac,"size":123},
        {"name":win,"size":456},{"name":format!("{win}.sig"),"size":300}]}]);
    for (track, name) in [
        (GithubTrack::Stable, mac.as_str()),
        (GithubTrack::Windows, win),
    ] {
        let result = github_release(&items, track).unwrap();
        assert_eq!(result.info["changes"], json!(["Shared notes"]));
        let package = result.package.unwrap();
        assert_eq!(package["name"], name);
        assert_eq!(package["tag"], "v3.0.0");
    }
}
