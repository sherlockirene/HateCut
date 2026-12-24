import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyNamedUpdate } from "./update-package.mjs";

// Match the production assets used by components/windows.rs.
export function productionModels() {
  const { repository, tag, catalogPrefix, manifests, retainProduction } =
    JSON.parse(readFileSync("scripts/native-speech/neutral-speech.lock.json", "utf8"));
  assert.equal(tag, "dependencies");
  const files = ["model.int8.onnx", "tokens.txt", "align.onnx", "punc.onnx"].map(name => {
    const group = name === "punc.onnx" ? "punctuate" : "speech";
    const entries = manifests[`${catalogPrefix}-arm64-${group}.json`].files;
    const { sha256, packed } = entries.find(entry => entry.name === name);
    const archive = `speech-production-0.1.0-${group}-${name}.gz`;
    const asset = retainProduction[archive];
    assert.equal(asset.size, packed);
    assert.match(sha256, /^[a-f0-9]{64}$/);
    assert.match(asset.sha256, /^[a-f0-9]{64}$/);
    return { name, sha256, archive, archiveSha256: asset.sha256 };
  });
  return { repository, tag, files };
}

function parts(version) {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  const values = version.split(".").map(Number);
  assert.ok(values.every(value => value <= 65535), "Windows 版本号超出范围");
  return values;
}

export function windowsManifest({ name, version, rustVersion, commit }, body) {
  parts(version);
  assert.equal(version, rustVersion, "请同步 package.json 和 Cargo.toml 版本");
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.equal(name, `HateCut_${version}_x64-setup.exe`);
  assert.ok(body.length > 0);
  return { schemaVersion: 1, platform: "windows", arch: "x64", channel: "unsigned-test",
    automatic: false, name, version, commit, bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") };
}

export function verifyWindowsUpdate(target, previous, body, signature, key) {
  windowsManifest(target, body);
  const current = parts(previous);
  const next = parts(target.version);
  const i = next.findIndex((value, index) => value !== current[index]);
  assert.ok(i >= 0 && next[i] > current[i], "禁止降级或同版本更新");
  assert.ok(key?.trim(), "缺少受信任的 Windows 更新公钥");
  return verifyNamedUpdate(target.name, target.version, body, signature, key.trim());
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , mode, installer, output, previous, publicKey] = process.argv;
  const version = JSON.parse(readFileSync("package.json", "utf8")).version;
  const rustVersion = readFileSync("src-tauri/Cargo.toml", "utf8").match(/^version = "([^"]+)"/m)?.[1];
  const target = { name: basename(installer), version, rustVersion, commit: process.env.GITHUB_SHA };
  const body = readFileSync(installer);
  const info = windowsManifest(target, body);
  if (mode === "verify") {
    verifyWindowsUpdate(target, previous, body, readFileSync(installer + ".sig", "utf8"), readFileSync(publicKey, "utf8"));
    productionModels();
    console.log("Windows update signature, version and production manifest checks passed");
  } else {
    assert.equal(mode, "inventory");
    info.productionModels = productionModels();
    info.models = JSON.parse(readFileSync("src/platform/referenceModelLinks.json", "utf8"));
    writeFileSync(output, JSON.stringify(info, null, 2) + "\n", { flag: "wx" });
  }
}
