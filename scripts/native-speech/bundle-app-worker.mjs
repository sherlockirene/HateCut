// Build only HateCut's adapter with the pinned ABI. Downloaded libraries are
// link-time inputs here: they and the headers never enter the app bundle.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { compileWorker } from "./compile-worker.mjs";

const load = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const inputs = load("./inputs.lock.json");
const neutral = load("./neutral-speech.lock.json");
const root = "https://github.com/sherlockirene/HateCut/releases/download/dependencies";
const names = ["libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib"];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const run = (tool, ...args) => execFileSync("/usr/bin/" + tool, args, { encoding: "utf8" }).trim();

export function getPinned(url, expected, limit) {
  const content = execFileSync("/usr/bin/curl", ["-q", "--proto", "=https", "--proto-redir", "=https", "-fLsS",
    "--max-redirs", "4", "--retry", "2", "--connect-timeout", "8", "--max-time", "100",
    "--max-filesize", String(limit), url], { env: { PATH: "/usr/bin:/bin" }, maxBuffer: limit + 64 * 1024 });
  assert.equal(sha(content), expected, "worker input digest: " + new URL(url).pathname);
  return content;
}

export function unpackLinkInput(packed, expected) {
  const bytes = gunzipSync(packed, { maxOutputLength: expected.size });
  assert.equal(bytes.length, expected.size);
  assert.equal(sha(bytes), expected.sha256);
  return bytes;
}

export function verifyExecutable(executable, arch) {
  assert.equal(run("lipo", "-archs", executable), arch === "x64" ? "x86_64" : arch);
  const linked = run("otool", "-L", executable).split("\n").slice(1).map(s => s.trim().split(" ")[0]);
  assert.ok(linked.includes("@rpath/libonnxruntime.dylib"));
  assert.ok(linked.includes("@rpath/libsherpa-onnx-c-api.dylib"));
  assert.ok(linked.every(path => names.some(name => path === "@rpath/" + name)
    || path.startsWith("/System/Library/") || path.startsWith("/usr/lib/")), "unexpected worker import");
  run("codesign", "--verify", "--strict", executable);
}

export function prepareCoreMLWorker(out) {
  const worker = join(out, "podcast-coreml-asr");
  const from = "scripts/native-speech/coreml/";
  execFileSync("/usr/bin/xcrun", ["swiftc", "-swift-version", "5", "-target", "arm64-apple-macos14.0", "-O",
    ...["Contract.swift", "Inference.swift", "main.swift"].map(name => from + name), "-o", worker], {stdio:"inherit"});
  run("codesign", "--force", "--sign", "-", worker);
  verifyCoreMLExecutable(worker);
  if (process.arch === "arm64") {
    assert.deepEqual(JSON.parse(execFileSync(worker, ["--contract-check"], {encoding:"utf8"})),
      {contract:"coreml-asr",schema:1}, "Core ML worker request contract");
  }
  return { worker, fingerprint: {size:statSync(worker).size,sha256:sha(readFileSync(worker))} };
}

export function verifyCoreMLExecutable(worker) {
  assert.equal(run("lipo", "-archs", worker), "arm64");
  const linked = run("otool", "-L", worker).split("\n").slice(1).map(s => s.trim().split(" ")[0]);
  assert.ok(linked.some(s => s.includes("/CoreML.framework/")));
  assert.ok(linked.every(path => path.startsWith("/System/Library/") || path.startsWith("/usr/lib/")));
  run("codesign", "--verify", "--strict", worker);
}

export function prepareAppWorker(stage, arch, appVersion, stable = false) {
  assert.ok(arch === "x64" || arch === "arm64");
  const triple = arch === "arm64" ? "aarch64" : "x86_64";
  const sdk = inputs.architectures[triple];
  const catalog = stable ? neutral.runtime[arch] : load(`./reference-catalog/${arch}-speech.json`);
  const legacyAssets = stable ? undefined : load("./dependencies-reference.lock.json");
  assert.equal(catalog.arch, triple);
  const expected = catalog.files.filter(entry => names.includes(entry.name));
  assert.deepEqual(expected.map(entry => entry.name), names);
  const link = join(stage, "link");
  const headers = join(link, "experiment");
  const out = join(stage, "out");
  mkdirSync(headers, { recursive: true });
  mkdirSync(out);
  for (const entry of expected) {
    const name = stable ? `${neutral.runtimePrefix}-${arch}-${entry.name}.gz`
      : `speech-reference-0.1.0-${arch}-speech-${entry.name}.gz`;
    const pinned = stable ? { bytes: entry.packed, sha256: entry.packedSha256 } : legacyAssets[name];
    assert.equal(pinned.bytes, entry.packed);
    const bytes = unpackLinkInput(getPinned(`${root}/${name}`, pinned.sha256, pinned.bytes), entry);
    const path = join(link, entry.name);
    writeFileSync(path, bytes, { flag: "wx" });
    assert.equal(run("lipo", "-archs", path), sdk.cpu);
    run("codesign", "--verify", "--strict", path);
  }
  const capi = `https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v${sdk.sherpa}/sherpa-onnx/c-api/c-api.h`;
  writeFileSync(join(headers, "c-api.h"), getPinned(capi, sdk.headerSha256, 1024 * 1024), { flag: "wx" });
  writeFileSync(join(headers, "ort.h"),
    getPinned(inputs.ortHeader.url, inputs.ortHeader.sha256, 1024 * 1024), { flag: "wx" });
  compileWorker(link, out, { ...process.env, MACOSX_DEPLOYMENT_TARGET: sdk.minTarget });
  const worker = join(out, "podcast-speech");
  run("codesign", "--force", "--sign", "-", worker);
  verifyExecutable(worker, arch);
  const metadata = { schema: 1, appVersion, arch: triple,
    worker: { size: statSync(worker).size, sha256: sha(readFileSync(worker)) },
    libraries: expected.map(({name, size, sha256}) => ({name, size, sha256})) };
  // The public production gate is only enabled alongside an independently
  // verified, signed catalog. Candidate bytes are never in the application.
  const coreML = stable && arch === "arm64" && process.env.HATECUT_ENABLE_COREML_ASR === "1"
    ? prepareCoreMLWorker(out) : undefined;
  if (coreML) metadata.coreML = coreML.fingerprint;
  console.log(`Compiled app-owned speech worker from this source for ${arch}; libraries are not bundled.`);
  return { worker, metadata, coreML: coreML?.worker };
}
