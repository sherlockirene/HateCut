//! Download and authenticate the complete original component catalog.
use super::*;

impl Transfer<'_> {
    pub(super) fn prepare_manifest(&self) -> Result<(tempfile::TempDir, Package)> {
        let group = models::package(self.id);
        let stage = self.stage_dir()?;
        let path = stage.path();
        let manifest = path.join("manifest.json");
        let sig = path.join("signature");
        let key = path.join("public.pem");
        let fixed = github::fixed_dependency_source(self.source.trim_end_matches('/'));
        for (suffix, dest, limit, label) in [
            ("json", &manifest, 65536, "组件目录 JSON"),
            ("json.sig", &sig, 4096, "组件目录签名"),
        ] {
            self.fetch(&format!("{group}.{suffix}"), dest, limit, false)
                .map_err(|mut error| {
                    if fixed {
                        error.message = format!("{label}：{}", error.message);
                    }
                    error
                })?;
        }
        let material = models::trust()?;
        let trusted = material.as_ref();
        // No application/CLI build accepts a test key. Only an isolated unit test
        // process can supply the in-memory signer's public half.
        #[cfg(all(test, target_os = "macos"))]
        let trusted = acceptance::fixture_or(trusted);
        fs::write(&key, trusted).map_err(io)?;
        let status = Command::new("/usr/bin/openssl")
            .args(["dgst", "-sha256", "-verify"])
            .arg(key)
            .arg("-signature")
            .arg(sig)
            .arg(&manifest)
            .stdout(Stdio::null())
            .status()
            .map_err(io)?;
        if !status.success() {
            return Err(invalid());
        }
        let data = fs::read(&manifest).map_err(io)?;
        crate::distribution::check_model_scope(group, &data)?;
        if group == coreml::SLOT {
            coreml::check_manifest(&data)?;
        }
        let package: Package = serde_json::from_slice(&data).map_err(|_| invalid())?;
        if package.id != group
            || package.arch != std::env::consts::ARCH
            || package.version.is_empty()
            || !package
                .files
                .iter()
                .map(|f| f.name.as_str())
                .eq(names(group)?.iter().copied())
            || package.files.iter().any(|e| {
                e.size == 0
                    || e.size > 4_000_000_000
                    || e.packed == 0
                    || e.packed > 4_000_000_000
                    || e.sha256.len() != 64
                    || !e.sha256.bytes().all(|c| c.is_ascii_hexdigit())
            })
        {
            return Err(invalid());
        }
        if group == "speech" {
            worker_bundle::matches_package(&package)?;
        }
        Ok((stage, package))
    }

    pub(super) fn check_version(&self, package: &Package) -> Result<()> {
        let version = semver::Version::parse(&package.version).map_err(|_| invalid())?;
        if let Some(local) = models::folder(self.dir, self.id)
            .and_then(|d| fs::read(d.join("manifest.json")).ok())
            .and_then(|data| serde_json::from_slice::<Package>(&data).ok())
            .and_then(|p| semver::Version::parse(&p.version).ok())
            && version < local
        {
            return Err(Error::new(
                "COMPONENT_DOWNGRADE",
                "组件源版本低于本机，已保留当前安装。",
            ));
        }
        Ok(())
    }

    pub(super) fn prepare(&self) -> Result<(tempfile::TempDir, Package)> {
        let prepared = self.prepare_manifest()?;
        self.check_version(&prepared.1)?;
        Ok(prepared)
    }
}
