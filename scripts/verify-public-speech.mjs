// The shipped executable must install and actually use all configured speech components without credentials.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

export function verifyPublicSpeech(cli, reference = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "hatecut-public-models-")));
  try {
    const sandbox = '(version 1)(allow default)(deny process-exec (regex #"/gh$"))';
    const env = { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: home, LC_ALL: "en_US.UTF-8" };
    const cliCall = (...args) => {
      const output = execFileSync("/usr/bin/sandbox-exec", ["-p", sandbox, cli, ...args],
        { cwd: home, env, encoding: "utf8", timeout: 900000 });
      const reply = JSON.parse(output);
      assert.equal(reply.ok, true);
      return reply.result;
    };
    const wanted = ["runtime", "sensevoice", "align", "vad", "punctuate"];
    const before = cliCall("components", "list");
    if (reference) {
      assert.equal(before.source, "");
      assert.equal(before.referenceConsent?.accepted, false);
      assert.equal(before.referenceConsent?.configured, true);
      assert.equal(cliCall("components", "accept-reference", "--id", before.referenceConsent.terms)
        .referenceConsent.accepted, true);
    }
    const ready = cliCall("components", "list");
    const prefix = process.env.HATECUT_COMPONENT_DEPENDENCY_PREFIX;
    if (prefix) {
      const root = "https://github.com/sherlockirene/HateCut/releases/download/dependencies";
      assert.equal(ready.source, root);
      const plans = cliCall("components", "inspect", "--id", "speech").models;
      const punc = cliCall("components", "inspect", "--id", "punctuate").models.punctuate;
      const arch = process.arch === "arm64" ? "arm64" : "x64";
      assert.deepEqual(plans.runtime.urls.map(url => new URL(url).pathname.split("/").at(-1)).sort(), [
        "speech-libonnxruntime.dylib.gz", "speech-libsherpa-onnx-c-api.dylib.gz", "speech-podcast-speech.gz",
      ].map(name => `${prefix}-${arch}-${name}`).sort());
      assert.ok(plans.runtime.urls.every(url => url.startsWith(`${root}/`)));
      assert.deepEqual(plans.align.urls, [`${root}/${prefix}-speech-align.onnx.gz`]);
      assert.ok(plans.sensevoice.urls.length === 1 && plans.sensevoice.urls.every(url => url.startsWith("https://github.com/k2-fsa/sherpa-onnx/")));
      assert.ok(punc.urls.length === 1 && punc.urls.every(url => url.startsWith("https://github.com/k2-fsa/sherpa-onnx/")));
      assert.ok(plans.vad.urls.length === 1 && plans.vad.urls.every(url => url.startsWith("https://raw.githubusercontent.com/SYSTRAN/faster-whisper/")));
      console.log(`Actual signed component plans use only shared project release and pinned vendor URLs: ${arch}.`);
    } else {
      assert.match(ready.source, /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/v\d/);
    }
    assert.ok(wanted.every(id => before.models.some(x => x.id === id && !x.installed)));
    const after = cliCall("components", "setup");
    for (const id of wanted) assert.equal(after.models.find(x => x.id === id)?.installed, true, id);

    const asset = join(dirname(cli), "../Resources/intro-demo/recording.flac");
    assert.equal(createHash("sha256").update(readFileSync(asset)).digest("hex"),
      "559f34d40b5fb3e4aa1144a6ed1ec8a6b704e171ea4b0614ec08e8f68793d432");
    const sample = join(home, "fictional-speech.wav");
    execFileSync(join(dirname(cli), "PodcastMedia/ffmpeg"),
      ["-v", "error", "-i", asset, "-t", "27", "-c:a", "pcm_s16le", "-y", sample], { env });
    const project = join(home, "check.podedit");
    const edit = (...args) => cliCall("--project", project, ...args);
    edit("project", "create");
    edit("asset", "add", "--input", sample);
    edit("speech", "prepare");
    const [track] = edit("speech", "run");
    for (const stage of ["transcription", "alignment", "punctuation"]) {
      assert.ok(track[stage]?.done > 0 && track[stage]?.failed === 0, stage);
    }
    assert.ok(edit("document", "read").charCount > 0);
    console.log("Anonymous first-run setup and real fictional-Mandarin transcription, alignment and punctuation verified.");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
