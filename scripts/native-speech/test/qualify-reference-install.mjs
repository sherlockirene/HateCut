// One clean no-login reference/learning run. The disposable RSA key lives in
// memory; no installer archive, weight, signature or transcript is published.
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { groups, nativeArch, writePayload } from "../manifest.mjs";

const wanted = ["runtime", "sensevoice", "align", "vad", "punctuate"];
const fixture = "src-tauri/resources/intro-demo/recording.flac";
const hash = data => createHash("sha256").update(data).digest("hex");

async function reference(root, sourceMedia, cargoTarget) {
  const dir = join(root, "catalog");
  const entries = JSON.parse(readFileSync(join(root, "entries.json"), "utf8"));
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const runtime = Object.fromEntries(entries.runtime.map(row => [row.name, row]));
  assert.equal(hash(readFileSync(fixture)), "559f34d40b5fb3e4aa1144a6ed1ec8a6b704e171ea4b0614ec08e8f68793d432");
  for (const group of ["speech", "punctuate"]) {
    const files = [];
    for (const name of groups[group])
      files.push(runtime[name] ?? entries.models[name] ?? await writePayload(group, name, join(root, "files"), dir));
    const body = Buffer.from(JSON.stringify({ id: group, version: "0.1.0", arch: nativeArch(), files }));
    writeFileSync(join(dir, group + ".json"), body, { flag: "wx" });
    writeFileSync(join(dir, group + ".json.sig"), sign("sha256", body, privateKey), { flag: "wx" });
    console.log("Reference manifest SHA-256", group, hash(body));
  }
  const compile = { ...process.env, CARGO_INCREMENTAL: "0", CARGO_PROFILE_DEV_DEBUG: "0", CARGO_TARGET_DIR: cargoTarget,
    GITHUB_ACTIONS: "true", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "example/hatecut-reference-only",
    GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/v" + JSON.parse(readFileSync("package.json")).version,
    HATECUT_RELEASE_BUILD: "1", HATECUT_RELEASE_CHANNEL: "public", HATECUT_REPO_FORK: "false", HATECUT_REPO_PRIVATE: "false",
    HATECUT_PUBLIC_CATALOG: "1", HATECUT_COMPONENT_REPOSITORY: "example/hatecut-reference-only",
    HATECUT_COMPONENT_TAG_ARM64: "v1.0.0-components-arm64", HATECUT_COMPONENT_TAG_X64: "v1.0.0-components-x64",
    HATECUT_COMPONENT_ALIGN_TAG: "",
    HATECUT_COMPONENT_PUBLIC_KEY_B64: Buffer.from(publicKey.export({ type: "spki", format: "pem" })).toString("base64"),
    HATECUT_UPDATER_PUBLIC_KEY: Buffer.from("untrusted comment: reference-only fixture\n"
      + Buffer.concat([Buffer.from("Ed"), Buffer.alloc(40)]).toString("base64") + "\n").toString("base64") };
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "TAURI_SIGNING_PRIVATE_KEY", "HATECUT_PUBLIC_UPDATER_PRIVATE_KEY",
    "HATECUT_COMPONENT_SIGNING_PRIVATE_KEY", "PODCAST_COMPONENT_SOURCE", "PODCAST_SPEECH_CONFIG"]) delete compile[name];
  execFileSync("cargo", ["build", "--locked", ...(process.env.HATECUT_RUNTIME_CARGO_OFFLINE === "1" ? ["--offline"] : []),
    "--bin", "podcastctl", "--manifest-path", "src-tauri/Cargo.toml"], { env: compile, stdio: "inherit", timeout: 900000 });

  const home = mkdtempSync("/private/tmp/hatecut-learning.");
  try {
    const packagedMediaPath = join(cargoTarget, "debug", "PodcastMedia");
    mkdirSync(packagedMediaPath, { recursive: true });
    for (const program of ["ffmpeg", "ffprobe"]) symlinkSync(join(sourceMedia, program), join(packagedMediaPath, program));
    const env = { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: home, LC_ALL: "en_US.UTF-8" };
    const profile = '(version 1)(allow default)(deny process-exec (regex #"/gh$"))';
    const policy = { env, cwd: home, encoding: "utf8", timeout: 360000, maxBuffer: 1 << 24 };
    const cli = (...args) => {
      const output = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, join(cargoTarget, "debug", "podcastctl"), ...args], policy);
      assert.equal(output.status, 0, "CLI error: " + (output.stdout ?? "").slice(0, 500));
      const result = JSON.parse(output.stdout);
      assert.equal(result.ok, true);
      return result.result;
    };
    assert.ok(cli("components", "list").models.every(x => !x.installed));
    const installed = cli("components", "setup", "--input", dir);
    assert.deepEqual(installed.models.filter(x => x.installed).map(x => x.id), wanted);
    console.log("Anonymous upstream install complete in empty HOME, no gh:", wanted.join(", "));
    const output = join(home, "fictional-27s.wav");
    execFileSync(join(packagedMediaPath, "ffmpeg"),
      ["-v", "error", "-i", resolve(fixture), "-t", "27", "-c:a", "pcm_s16le", "-y", output], { env });
    const edit = (...args) => cli("--project", join(home, "reference.podedit"), ...args);
    edit("project", "create"); edit("asset", "add", "--input", output); edit("speech", "prepare");
    const [track] = edit("speech", "run");
    for (const phase of ["transcription", "alignment", "punctuation"])
      assert.ok(track[phase]?.done > 0 && track[phase]?.failed === 0, phase + " incomplete");
    const chars = edit("document", "read").charCount;
    assert.ok(chars > 0);
    console.log("Recorded first-install proof:", JSON.stringify({ arch: nativeArch(), chars,
      transcription: track.transcription.done, alignment: track.alignment.done, punctuation: track.punctuation.done }));
  } finally { rmSync(home, { recursive: true, force: true }); }
}

if (import.meta.main) await reference(...process.argv.slice(2).map(p => resolve(p)));
