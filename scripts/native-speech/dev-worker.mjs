import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getPinned, prepareCoreMLWorker, verifyExecutable } from "./bundle-app-worker.mjs";
import { compileWorker } from "./compile-worker.mjs";

const load = file => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const support = "Library/Application Support/com.hatecut.desktop/components";
const trust = readFileSync(new URL("../../src-tauri/src/components/dev-production-key.sha256", import.meta.url), "utf8").trim();
const libraryNames = ["libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib"];

function regular(path, limit) {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size <= limit);
  return readFileSync(path);
}

export function installedRuntime(root, arch, expected) {
  const pointer = regular(join(root, "runtime-libs-v1.active"), 150).toString();
  assert(/^runtime-libs-v1-[A-Za-z0-9-]+$/.test(pointer));
  const runtime = join(root, pointer);
  assert.equal(realpathSync(runtime), runtime);
  const publicKey = join(runtime, "public.pem");
  assert.equal(sha(regular(publicKey, 4096)), trust);
  const manifest = join(runtime, "manifest.json");
  const signature = join(runtime, "signature");
  const signed = JSON.parse(regular(manifest, 65536));
  regular(signature, 4096);
  execFileSync("/usr/bin/openssl", ["dgst", "-sha256", "-verify", publicKey, "-signature", signature, manifest], { stdio: "ignore" });
  assert.equal(signed.purpose, "production");
  assert.equal(signed.id, "speech");
  assert.equal(signed.arch, arch);
  for (const entry of expected) {
    const path = join(runtime, entry.name);
    assert(signed.files.some(value => value.name === entry.name && value.size === entry.size && value.sha256 === entry.sha256));
    assert.equal(sha(regular(path, entry.size)), entry.sha256);
  }
  return runtime;
}

function devDirectory(path, formalRoot) {
  path = resolve(path);
  const fromFormal = relative(dirname(formalRoot), path);
  assert(fromFormal === ".." || fromFormal.startsWith("../") || isAbsolute(fromFormal),
    "worker output must be outside formal app data");
  let existing = path;
  while (!existsSync(existing)) existing = dirname(existing);
  assert.equal(realpathSync(existing), existing, "unexpected linked development path");
  mkdirSync(path, {recursive:true});
  assert.equal(realpathSync(path), path, "unexpected linked development directory");
}

function atomicWrite(path, bytes) {
  const stage = mkdtempSync(join(dirname(path), ".write-"));
  try {
    const temp = join(stage, "data");
    writeFileSync(temp, bytes, { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function header(path, url, digest) {
  if (existsSync(path) && sha(regular(path, 1024 * 1024)) === digest) return;
  atomicWrite(path, getPinned(url, digest, 1024 * 1024));
}

function workerOutput(directory, executable, formalRoot) {
  const bytes = readFileSync(executable);
  const fingerprint = { size: bytes.length, sha256: sha(bytes) };
  const parent = join(directory, fingerprint.sha256);
  const target = join(parent, executable.split("/").at(-1));
  devDirectory(parent, formalRoot);
  if (!existsSync(target)) renameSync(executable, target);
  assert.equal(sha(regular(target, fingerprint.size)), fingerprint.sha256);
  return fingerprint;
}

export function prepareDevSpeech({ home = homedir(), target, version, arch = process.arch }) {
  const disabledWorker = { HATECUT_DEV_REUSE: "1", HATECUT_DEV_RUNTIME: "", HATECUT_DEV_WORKER_METADATA: "" };
  if (process.platform !== "darwin" || !["x64", "arm64"].includes(arch)) return {};
  if (process.env.PODCAST_SPEECH_CONFIG) return {};
  const root = join(realpathSync(home), support);
  if (!existsSync(join(root, "runtime-libs-v1.active"))) return disabledWorker;
  const triple = arch === "x64" ? "x86_64" : "aarch64";
  const inputs = load("./inputs.lock.json");
  const sdk = inputs.architectures[triple];
  const runtimeLock = load("./neutral-speech.lock.json").runtime[arch];
  const libraries = runtimeLock.files.filter(f => libraryNames.includes(f.name)).map(({name,size,sha256}) => ({name,size,sha256}));
  const output = join(target, "debug", "PodcastSpeech");
  try {
    const runtime = installedRuntime(root, triple, libraries);
    const coreML = arch === "arm64" && existsSync(join(root, "sensevoice-coreml.active"));
    const key = sha(Buffer.concat([
      Buffer.from(JSON.stringify([version, runtime, sdk, inputs.ortHeader, libraries, coreML])),
      ...["./worker.mm", "./benchmark.h", "./sensevoice.h", "./punctuation.h", "./alignment.h", "./vad.h", "./asr-trace.h", "./compile-worker.mjs", "./bundle-app-worker.mjs", "./dev-worker.mjs"].map(path => readFileSync(new URL(path, import.meta.url))),
      ...(coreML ? ["Contract.swift", "Inference.swift", "main.swift"].map(file => readFileSync(new URL("./coreml/" + file, import.meta.url))) : []),
    ]));
    devDirectory(output, root);
    const cached = join(output, "dev-" + key + ".json");
    if (existsSync(cached)) {
      try {
        const metadata = JSON.parse(regular(cached, 8192));
        assert.deepEqual([metadata.schema, metadata.appVersion, metadata.arch, metadata.libraries], [1, version, triple, libraries]);
        for (const [fingerprint, name] of [[metadata.worker, "podcast-speech"], [metadata.coreML, "podcast-coreml-asr"]]) {
          if (fingerprint) {
            assert(/^[0-9a-f]{64}$/.test(fingerprint.sha256));
            assert.equal(sha(regular(join(output, fingerprint.sha256, name), fingerprint.size)), fingerprint.sha256);
          }
        }
        if (coreML) assert(metadata.coreML);
        return { ...disabledWorker, HATECUT_DEV_RUNTIME: runtime, HATECUT_DEV_WORKER_METADATA: JSON.stringify(metadata) };
      } catch { /* rebuild the local executable, not any model */ }
    }
    const headers = join(output, "dev-headers", triple, "experiment");
    devDirectory(headers, root);
    header(join(headers, "c-api.h"), "https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v" + sdk.sherpa + "/sherpa-onnx/c-api/c-api.h", sdk.headerSha256);
    header(join(headers, "ort.h"), inputs.ortHeader.url, inputs.ortHeader.sha256);
    const stage = mkdtempSync(join(output, ".dev-build-"));
    try {
      compileWorker(join(headers, ".."), stage, { ...process.env, MACOSX_DEPLOYMENT_TARGET: sdk.minTarget }, runtime);
      const executable = join(stage, "podcast-speech");
      execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", executable], { stdio:"ignore" });
      verifyExecutable(executable, arch);
      const worker = workerOutput(output, executable, root);
      const metadata = { schema:1, appVersion:version, arch:triple, worker, libraries };
      if (coreML) {
        try {
          const result = prepareCoreMLWorker(stage);
          metadata.coreML = workerOutput(output, result.worker, root);
        } catch {
          console.error("未能编译本次开发版的 Core ML 程序。不会自动改用 ONNX。");
        }
      }
      atomicWrite(cached, JSON.stringify(metadata));
      return { ...disabledWorker, HATECUT_DEV_RUNTIME: runtime, HATECUT_DEV_WORKER_METADATA: JSON.stringify(metadata) };
    } finally { rmSync(stage, { recursive:true, force:true }); }
  } catch {
    console.error("开发使用正式版模型：未能验证已安装运行库或准备当前语音程序。不会下载、覆盖或切换模型。");
    return disabledWorker;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [target, version] = process.argv.slice(2);
  if (!target || !version) throw Error("Usage: dev-worker.mjs TARGET APP_VERSION");
  process.stdout.write(JSON.stringify(prepareDevSpeech({target, version})));
}
