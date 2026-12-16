// Cold, anonymous qualification of the known public runtime and VAD inputs.
// Writes an unsigned *partial* inventory, never an installable manifest or release.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { groups, nativeArch, writePayload } from "./manifest.mjs";
import { inputs, prepare } from "./runtime-only.mjs";

const lock = JSON.parse(readFileSync(new URL("./inputs.lock.json", import.meta.url)));
const fixturePath = "src-tauri/resources/intro-demo/recording.flac";
const fixtureHash = "559f34d40b5fb3e4aa1144a6ed1ec8a6b704e171ea4b0614ec08e8f68793d432";
const publicPayloads = ["podcast-speech", "libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib", "vad.onnx"];
const rootOf = file => realpathSync(dirname(resolve(file)));
const sha = path => createHash("sha256").update(readFileSync(path)).digest("hex");

export function notices(arch) {
  const [sdk] = inputs(arch);
  return Object.entries(lock.runtimeNotices).map(([name, entry]) => {
    const base = name.startsWith("sherpa-")
      ? "https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v" + sdk.sherpa
      : "https://raw.githubusercontent.com/microsoft/onnxruntime/v" + sdk.ort;
    return { name, sha256: entry.sha256, url: entry.url ?? base + "/" + entry.path };
  });
}

function fetch(input, to) {
  assert.match(input.sha256, /^[0-9a-f]{64}$/);
  assert.match(new URL(input.url).hostname, /^(github\.com|raw\.githubusercontent\.com)$/);
  execFileSync("/usr/bin/curl", ["-q", "--proto", "=https", "--proto-redir", "=https", "--location",
    "--max-redirs", "4", "--fail", "--silent", "--show-error", "--retry", "2", "--connect-timeout", "15",
    "--max-time", "180", "--max-filesize", "100000000", "--output", to, input.url],
  { env: { PATH: "/usr/bin:/bin" }, stdio: ["ignore", "ignore", "inherit"] });
  assert.equal(sha(to), input.sha256, "incorrect pinned source: " + basename(to));
}

export function proveVad(runtime, temporary, ffmpeg = "ffmpeg", data = runtime) {
  const talk = join(temporary, "fictional.wav");
  const quiet = join(temporary, "silent.wav");
  assert.equal(sha(fixturePath), fixtureHash);
  execFileSync(ffmpeg, ["-nostdin", "-v", "error", "-i", fixturePath,
    "-t", "5", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", talk]);
  execFileSync(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono",
    "-t", "2", "-c:a", "pcm_s16le", quiet]);
  const requests = [talk, quiet, talk, quiet].map(audio =>
    JSON.stringify({ op: "vad", audio, ownedStartMs: 0, ownedEndMs: 5000 })).join("\n");
  const output = execFileSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)(deny network*)(deny process-fork)",
    join(runtime, "podcast-speech"), "vad", data],
  { input: requests + "\n", timeout: 45000, env: { HOME: temporary, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  const [spoken, silent, repeatedSpoken, repeatedSilence] = output.trim().split("\n").map(JSON.parse);
  assert.deepEqual(repeatedSpoken, spoken);
  assert.deepEqual(repeatedSilence, silent);
  assert.ok(spoken.spans.length > 0 && spoken.spans.every(s => 0 <= s.startMs && s.startMs < s.endMs && s.endMs <= 5000));
  assert.deepEqual(silent.spans, []);
  return { speechSpans: spoken.spans.length, silenceSpans: silent.spans.length };
}

export async function inventory(runtime, stage, arch, licenseSources) {
  const files = [];
  for (const name of publicPayloads) {
    const entry = await writePayload("speech", name, runtime, stage);
    files.push({ ...entry, packedSha256: sha(join(stage, "speech-" + name + ".gz")) });
  }
  const missing = {
    speech: groups.speech.filter(name => !publicPayloads.includes(name)),
    punctuate: groups.punctuate,
  };
  return { schema: 1, status: "partial-runtime-candidate", arch, files, missing,
    sources: inputs(arch).map(({ url, sha256 }) => ({ url, sha256 })), licenseSources };
}

export async function qualify(dest) {
  const cwd = realpathSync(".");
  const parent = rootOf(dest);
  const final = join(parent, basename(dest));
  assert.ok(parent !== cwd && !parent.startsWith(cwd + sep), "use a path outside the repository");
  assert.ok(!existsSync(final), "candidate must not overwrite an existing directory");
  const arch = nativeArch();
  const tmp = mkdtempSync(join(parent, ".public-runtime-"));
  const runtime = join(tmp, "native");
  const upstream = join(tmp, "upstream");
  const stage = join(tmp, "candidate");
  try {
    for (const dir of [upstream, stage, join(stage, "notices")]) mkdirSync(dir);
    for (const value of inputs(arch)) fetch(value, join(upstream, basename(new URL(value.url).pathname)));
    const terms = notices(arch);
    for (const value of terms) fetch(value, join(stage, "notices", value.name));
    prepare(upstream, runtime);
    console.log("Actual offline VAD:", proveVad(runtime, tmp));
    const first = await inventory(runtime, stage, arch, terms);
    const again = join(tmp, "repacked");
    mkdirSync(again);
    assert.deepEqual(await inventory(runtime, again, arch, terms), first, "identical input should produce identical packed bytes");
    writeFileSync(join(stage, "notices", "HateCut-Runtime.md"), [
      "# HateCut speech runtime candidate",
      "",
      "HateCut builds podcast-speech from its GPL-3.0-only source and adjusts the shared-library IDs, load paths",
      "and ad-hoc signatures. The upstream sherpa-onnx and ONNX Runtime binaries retain their own licenses.",
      "The separate Silero VAD ONNX originates in the fixed SYSTRAN faster-whisper release from the Silero Team.",
      "This is a partial validation output, not an installable or approved distribution.",
      "See runtime-candidate.json for the pinned inputs' license documents and SHA-256 values.",
      "",
    ].join("\n"), { flag: "wx" });
    writeFileSync(join(stage, "runtime-candidate.json"), JSON.stringify(first, null, 2) + "\n", { flag: "wx" });
    renameSync(stage, final);
    console.log(arch, first.status, "gzip reproducible; missing:", first.missing);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const [output] = process.argv.slice(2);
  assert.ok(output, "usage: public-runtime.mjs NEW_DIR");
  await qualify(output);
}
