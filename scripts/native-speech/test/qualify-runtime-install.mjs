// Acceptance only. The disposable signing key exists only in memory. No app bundle,
// remote storage, real speech profile, login, or synthetic claim of complete ASR.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { groups, nativeArch } from "../manifest.mjs";
import { proveVad } from "../public-runtime.mjs";

const lock = JSON.parse(readFileSync(new URL("../inputs.lock.json", import.meta.url)));
const run = promisify(execFile);
const sha = value => createHash("sha256").update(value).digest("hex");
const compileContext = publicKey => ({
  GITHUB_ACTIONS: "true", GITHUB_SERVER_URL: "https://github.com", GITHUB_EVENT_NAME: "push",
  GITHUB_REPOSITORY: "example/hatecut-runtime-fixture",
  GITHUB_REF: "refs/tags/v" + JSON.parse(readFileSync("package.json")).version,
  HATECUT_RELEASE_BUILD: "1", HATECUT_RELEASE_CHANNEL: "public",
  HATECUT_REPO_PRIVATE: "false", HATECUT_REPO_FORK: "false",
  HATECUT_COMPONENT_REPOSITORY: "example/hatecut-runtime-fixture",
  HATECUT_PUBLIC_CATALOG: "1",
  HATECUT_COMPONENT_TAG_ARM64: "v1.0.0-components-arm64",
  HATECUT_COMPONENT_TAG_X64: "v1.0.0-components-x64",
  HATECUT_COMPONENT_PUBLIC_KEY_B64: Buffer.from(publicKey.export({ type: "spki", format: "pem" })).toString("base64"),
  HATECUT_UPDATER_PUBLIC_KEY: Buffer.from("untrusted comment: inactive test fixture\n"
    + Buffer.concat([Buffer.from("Ed"), Buffer.alloc(40)]).toString("base64") + "\n").toString("base64"),
});

async function verify(candidate, target) {
  const inv = JSON.parse(readFileSync(join(candidate, "runtime-candidate.json"), "utf8"));
  assert.equal(inv.status, "partial-runtime-candidate");
  assert.equal(inv.arch, nativeArch());
  assert.deepEqual(inv.missing, { speech: ["model.int8.onnx", "tokens.txt", "align.onnx"], punctuate: ["punc.onnx"] });
  assert.equal(inv.files.find(row => row.name === "vad.onnx")?.sha256, lock.vad.sha256);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const set = new Map();
  const actual = new Map(inv.files.map(({ packedSha256, ...row }) => {
    const name = "speech-" + row.name + ".gz";
    const file = join(candidate, name);
    assert.equal(sha(readFileSync(file)), packedSha256);
    set.set(name, file);
    return [row.name, row];
  }));
  const placeholder = name => ({ name, size: 1, packed: 1, sha256: sha("missing test only: " + name) });
  const manifest = (id, arch) => Buffer.from(JSON.stringify({
    id, version: "1.0.0", arch, files: groups[id].map(name => actual.get(name) ?? placeholder(name)),
  }));
  const server = createServer((req, res) => {
    if (req.method !== "GET") return res.writeHead(405).end();
    const [mode, name] = (req.url ?? "").slice(1).split("/");
    const group = name?.startsWith("speech") ? "speech" : "punctuate";
    let body;
    if (["good", "bad-signature", "wrong-arch", "changed"].includes(mode)) {
      if (name === group + ".json" || name === group + ".json.sig") {
        const arch = mode === "wrong-arch" ? (nativeArch() === "x86_64" ? "aarch64" : "x86_64") : nativeArch();
        body = manifest(group, arch);
        if (name.endsWith(".sig")) {
          body = sign("sha256", body, privateKey);
          if (mode === "bad-signature") body[0] ^= 1;
        }
      } else if (set.has(name)) {
        body = readFileSync(set.get(name));
        if (mode === "changed" && name === "speech-vad.onnx.gz") body[body.length-5] ^= 1;
      }
    }
    if (!body) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Length": body.length }).end(body);
  });
  const home = mkdtempSync("/private/tmp/hatecut-runtime-proof.");
  try {
    const cargoEnv = { ...process.env, ...compileContext(publicKey), CARGO_INCREMENTAL: "0",
      CARGO_PROFILE_DEV_DEBUG: "0", CARGO_TARGET_DIR: target };
    for (const key of ["GH_TOKEN", "GITHUB_TOKEN", "TAURI_SIGNING_PRIVATE_KEY", "HATECUT_PUBLIC_UPDATER_PRIVATE_KEY",
      "PODCAST_COMPONENT_SOURCE", "PODCAST_SPEECH_CONFIG", "HATECUT_COMPONENT_ALIGN_TAG"]) delete cargoEnv[key];
    execFileSync("cargo", ["build", "--locked", ...(process.env.HATECUT_RUNTIME_CARGO_OFFLINE === "1" ? ["--offline"] : []),
      "--bin", "podcastctl", "--manifest-path", "src-tauri/Cargo.toml"],
    { env: cargoEnv, stdio: "inherit", timeout: 900000 });
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    const base = "http://127.0.0.1:" + server.address().port;
    const env = { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", NO_PROXY: "127.0.0.1" };
    const cli = async (...args) => {
      try {
        return JSON.parse((await run(join(target, "debug", "podcastctl"), ["components", ...args],
          { env, timeout: 90000, encoding: "utf8" })).stdout);
      } catch (e) { if (e.stdout?.startsWith("{")) return JSON.parse(e.stdout); throw e; }
    };
    const componentDir = join(home, "Library/Application Support/com.podcasteditor.desktop/components");
    assert.ok(!existsSync(componentDir));
    const install = (id, mode) => cli("install", "--id", id, "--input", base + "/" + mode);
    for (const mode of ["bad-signature", "wrong-arch"])
      assert.equal((await install("runtime", mode)).error.code, "COMPONENT_INVALID");
    assert.equal((await install("runtime", "good")).ok, true);
    assert.equal((await install("vad", "good")).ok, true);
    const active = id => readFileSync(join(componentDir, id + ".active"), "utf8");
    const before = [active("runtime"), active("vad")];
    assert.equal((await install("vad", "changed")).error?.code, "COMPONENT_INVALID");
    assert.deepEqual([active("runtime"), active("vad")], before);
    assert.equal((await cli("setup", "--input", base + "/good")).ok, false, "must not report complete public setup");
    const list = (await cli("list")).result.models.filter(x => x.installed).map(x => x.id);
    assert.deepEqual(list, ["runtime", "vad"]);
    const runtime = join(componentDir, active("runtime"));
    const vad = join(componentDir, active("vad"));
    assert.equal(sha(readFileSync(join(vad, "vad.onnx"))), lock.vad.sha256);
    // The worker binary and its loaded dylibs come from the verified installation;
    // its separate data directory is the verified VAD component.
    console.log("Actual installed VAD inference:", proveVad(runtime, home, "ffmpeg", vad));
    console.log("Isolated real CLI installed only runtime & VAD. Rejected wrong arch, wrong signature, modified gzip and incomplete setup.");
  } finally {
    if (server.listening) {
      server.closeAllConnections();
      server.close();
    }
    rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.main) await verify(realpathSync(process.argv[2]), resolve(process.argv[3]));
