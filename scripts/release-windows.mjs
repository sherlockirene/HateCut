import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyNamedUpdate } from "./update-package.mjs";

// Report the pending upstream review alongside the actual weights selected
// by components/windows.rs. A source archive and an exported ONNX differ.
export function modelReview() {
  const read = file => JSON.parse(readFileSync("scripts/native-speech/" + file, "utf8"));
  const { onHold } = read("inputs.lock.json");
  const { manifests } = read("neutral-speech.lock.json");
  const entries = ["speech", "punctuate"].flatMap(id =>
    manifests[`speech-production-0.1.1-arm64-${id}.json`].files);
  const names = { sensevoice: ["model.int8.onnx", "tokens.txt"], align: ["align.onnx"], punctuate: ["punc.onnx"] };
  return Object.entries(onHold).map(([id, record]) => {
    const sha256 = names[id].map(name => entries.find(entry => entry.name === name).sha256);
    assert.ok(record.reason && sha256.every(hash => /^[a-f0-9]{64}$/.test(hash)));
    return { id, reason: record.reason, files: names[id], sha256 };
  });
}

export function requireReviewedModels(review) {
  assert.equal(review.length, 0, "模型分发待复核 " + review.map(row => row.id).join(", "));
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
    requireReviewedModels(modelReview());
    console.log("Windows update signature, version and model review checks passed");
  } else {
    assert.equal(mode, "inventory");
    info.pendingModelReview = modelReview();
    info.models = JSON.parse(readFileSync("src/platform/referenceModelLinks.json", "utf8"));
    writeFileSync(output, JSON.stringify(info, null, 2) + "\n", { flag: "wx" });
  }
}
