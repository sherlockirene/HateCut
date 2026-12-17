// The shipped executable must install and actually use all configured speech components without credentials.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

export function verifyPublicSpeech(cli, reference = false, installedHome) {
  const home = installedHome ?? realpathSync(mkdtempSync(join(tmpdir(), "hatecut-public-models-")));
  try {
    const sandbox = '(version 1)(allow default)(deny process-exec (regex #"/gh$"))';
    const env = { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: home, LC_ALL: "en_US.UTF-8" };
    const invoke = (rule, ...args) => {
      const output = execFileSync("/usr/bin/sandbox-exec", ["-p", rule, cli, ...args],
        { cwd: home, env, encoding: "utf8", timeout: 900000 });
      const reply = JSON.parse(output);
      assert.equal(reply.ok, true);
      return reply.result;
    };
    const cliCall = (...args) => invoke(sandbox, ...args);
    const before = cliCall("components", "list");
    const coreml = "sensevoice-coreml";
    const hasCoreML = before.models.some(x => x.id === coreml);
    const asr = before.asrModel ?? "sensevoice";
    const wanted = ["runtime", asr, "align", "vad", "punctuate"];
    if (reference && !installedHome) {
      assert.equal(before.source, "");
      assert.equal(before.referenceConsent?.accepted, false);
      assert.equal(before.referenceConsent?.configured, true);
      assert.equal(cliCall("components", "accept-reference", "--id", before.referenceConsent.terms)
        .referenceConsent.accepted, true);
    }
    const ready = cliCall("components", "list");
    const prefix = process.env.HATECUT_COMPONENT_DEPENDENCY_PREFIX;
    const runtimePrefix = reference ? prefix : "speech-runtime-0.1.0";
    const weightPrefix = reference ? prefix : "speech-production-0.1.0";
    const bundled = process.env.HATECUT_APP_SPEECH_METADATA
      ? JSON.parse(process.env.HATECUT_APP_SPEECH_METADATA) : undefined;
    if (prefix) {
      const root = "https://github.com/sherlockirene/HateCut/releases/download/dependencies";
      assert.equal(ready.source, root);
      const plans = cliCall("components", "inspect", "--id", "speech").models;
      const punc = cliCall("components", "inspect", "--id", "punctuate");
      const arch = process.arch === "arm64" ? "arm64" : "x64";
      const names = ["speech-libonnxruntime.dylib.gz", "speech-libsherpa-onnx-c-api.dylib.gz"];
      if (!bundled) names.push("speech-podcast-speech.gz");
      assert.deepEqual(plans.runtime.urls.map(url => new URL(url).pathname.split("/").at(-1)).sort(),
        names.map(name => `${runtimePrefix}-${arch}-${reference ? name : name.replace(/^speech-/, "")}`).sort());
      assert.ok(plans.runtime.urls.every(url => url.startsWith(`${root}/`)));
      assert.deepEqual(plans.align.urls, [`${root}/${weightPrefix}-speech-align.onnx.gz`]);
      if (reference) {
        assert.ok(plans.sensevoice.urls.length === 1 && plans.sensevoice.urls.every(url => url.startsWith("https://github.com/k2-fsa/sherpa-onnx/")));
        assert.ok(punc.urls.length === 1 && punc.urls.every(url => url.startsWith("https://github.com/k2-fsa/sherpa-onnx/")));
      } else {
        assert.deepEqual(plans.sensevoice.urls, [
          `${root}/${weightPrefix}-speech-model.int8.onnx.gz`, `${root}/${weightPrefix}-speech-tokens.txt.gz`,
        ]);
        assert.deepEqual(punc.urls, [`${root}/${weightPrefix}-punctuate-punc.onnx.gz`]);
      }
      assert.ok(plans.vad.urls.length === 1 && plans.vad.urls.every(url => url.startsWith("https://raw.githubusercontent.com/SYSTRAN/faster-whisper/")));
      console.log(`Actual signed component plans use only shared project release and pinned vendor URLs: ${arch}.`);
    } else {
      assert.match(ready.source, /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/v\d/);
    }
    if (!installedHome) assert.ok(wanted.every(id => before.models.some(x => x.id === id && !x.installed)));
    const after = installedHome ? before : cliCall("components", "setup");
    for (const id of wanted) assert.equal(after.models.find(x => x.id === id)?.installed, true, id);

    const store = join(home, "Library", "Application Support",
      reference ? "com.hatecut.reference" : "com.hatecut.desktop", "components");
    const storage = invoke(sandbox + "(deny network*)", "storage", "inspect");
    assert.equal(storage.scoped, true);
    assert.equal(storage.projectBytes, 0);
    assert.ok(storage.items.some(row => row.id === "runtime" && row.group === "locked" && row.bytes > 0
      && row.paths.every(path => path.startsWith(store + "/"))));
    if (bundled) {
      const active = readFileSync(join(store, "runtime-libs-v1.active"), "utf8");
      assert.match(active, /^runtime-libs-v1-[A-Za-z0-9]+$/);
      assert.deepEqual(readdirSync(join(store, active)).sort(), [
        "libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib", "manifest.json", "public.pem", "signature",
      ]);
      const program = join(store, "speech-programs-v1", active, bundled.worker.sha256, "podcast-speech");
      assert.equal(createHash("sha256").update(readFileSync(program)).digest("hex"), bundled.worker.sha256);
      console.log("Cold library-only runtime and this exact bundled worker served all local speech tasks.");
    }
    if (bundled?.coreML) {
      assert.equal(process.arch, "arm64");
      assert.equal(hasCoreML, true);
      if (!installedHome) {
        assert.equal(asr, coreml, "fresh Apple Silicon installs recommend only Core ML ASR");
        assert.equal(after.models.find(x => x.id === "sensevoice")?.installed, false,
          "recommended setup must not download ONNX ASR");
        assert.ok(!readdirSync(store).some(name => /^sensevoice-(?!coreml)/.test(name)));
        const offlinePolicy = sandbox + "(deny network*)";
        const offline = (...args) => invoke(offlinePolicy, "components", ...args);
        const denyActivation = (id, code, selected) => {
          const failure = spawnSync("/usr/bin/sandbox-exec", ["-p", offlinePolicy, cli,
            "components", "activate", "--id", id], { cwd: home, env, encoding: "utf8", timeout: 60000 });
          assert.equal(failure.error, undefined);
          assert.notEqual(failure.status, 0);
          const reply = JSON.parse(failure.stdout);
          assert.equal(reply.ok, false);
          assert.equal(reply.error.code, code);
          assert.equal(offline("profiles").asrSelection, selected,
            "blocked activation must preserve the effective backend");
        };
        const profiles = offline("profiles");
        denyActivation("onnx-cpu", "PROFILE_UNAVAILABLE", "apple-coreml");
        assert.equal(profiles.current, "apple-coreml", "Core ML is the verified effective new default");
        const fallback = offline("select", "--id", "onnx-cpu");
        assert.equal(fallback.asrSelection, "onnx-cpu");
        assert.equal(fallback.asrReady, false, "selecting fallback does not download ONNX implicitly");
        assert.equal(offline("select", "--id", "auto").current, "apple-coreml");
        console.log("Fresh Apple Silicon confirmed Core ML only, with explicit ONNX fallback and no duplicate download.");

        // Exercise the upgrade entry in the same disposable HOME, with real
        // ONNX weights present. Never remove or update anyone's regular store.
        assert.match(home, /\/hatecut-public-models-[^/]+$/);
        const legacy = cliCall("components", "install", "--id", "sensevoice");
        assert.equal(legacy.asrModel, coreml, "installing ONNX must not change automatic Core ML");
        assert.equal(offline("profiles").current, "apple-coreml");
        assert.equal(offline("activate", "--id", "onnx-cpu").asrSelection, "onnx-cpu");
        assert.ok([...wanted.filter(id => id !== coreml), "sensevoice"]
          .every(id => legacy.models.find(row => row.id === id)?.installed));
        const onnx = () => {
          const leaf = readFileSync(join(store, "sensevoice.active"), "utf8");
          assert.match(leaf, /^sensevoice-[a-zA-Z0-9]+$/);
          return [leaf, ...["model.int8.onnx", "tokens.txt", "manifest.json"].map(name =>
            createHash("sha256").update(readFileSync(join(store, leaf, name))).digest("hex"))];
        };
        const preserved = onnx();
        cliCall("components", "remove", "--id", coreml);
        assert.ok(!readdirSync(store).some(name => name.startsWith(coreml + "-") || name === coreml + ".active"));

        // This is the real catalog used by the desktop dialog, not setup.
        const panel = cliCall("components", "catalog");
        assert.equal(panel.asrModel, "sensevoice");
        const visible = panel.models.find(item => item.id === coreml);
        assert.equal(visible?.installed, false);
        assert.deepEqual(visible.available, cliCall("components", "inspect", "--id", coreml));
        assert.ok(visible.available.urls.length > 0 &&
          visible.available.urls.every(url => url.startsWith(ready.source + "/")));

        denyActivation("apple-coreml", "COREML_COMPONENT", "onnx-cpu");
        const added = cliCall("components", "install", "--id", coreml);
        assert.equal(added.models.find(item => item.id === coreml)?.installed, true);
        assert.equal(offline("profiles").asrSelection, "onnx-cpu");
        assert.deepEqual(onnx(), preserved, "Installing Core ML must preserve the ONNX pointer and files");
        assert.equal(offline("activate", "--id", "apple-coreml").current, "apple-coreml");
        console.log("Actual installed-model activation on Apple Silicon: signed install, missing-model rejection without switch, both activation directions, and old ONNX bytes preserved.");

      }
    } else if (bundled) {
      assert.equal(hasCoreML, false, "no Core ML option on unsupplied builds");
      assert.equal(asr, "sensevoice", "Intel/non-enabled builds retain ONNX");
    }
    const asset = join(dirname(cli), "../Resources/intro-demo/recording.flac");
    assert.equal(createHash("sha256").update(readFileSync(asset)).digest("hex"),
      "559f34d40b5fb3e4aa1144a6ed1ec8a6b704e171ea4b0614ec08e8f68793d432");
    const sample = join(home, "fictional-speech.wav");
    execFileSync(join(dirname(cli), "PodcastMedia/ffmpeg"),
      ["-v", "error", "-i", asset, "-t", "27", "-c:a", "pcm_s16le", "-y", sample], { env });
    const project = join(home, "check.podedit");
    const inferPolicy = installedHome ? sandbox + "(deny network*)" : sandbox;
    const edit = (...args) => invoke(inferPolicy, "--project", project, ...args);
    edit("project", "create");
    edit("asset", "add", "--input", sample);
    edit("speech", "prepare");
    const [track] = edit("speech", "run");
    for (const stage of ["transcription", "alignment", "punctuation"]) {
      assert.ok(track[stage]?.done > 0 && track[stage]?.failed === 0, stage);
    }
    assert.ok(edit("document", "read").charCount > 0);
    console.log(installedHome ? "GUI-installed models served real fictional-Mandarin transcription, alignment and punctuation." :
      "Anonymous first-run setup and real fictional-Mandarin transcription, alignment and punctuation verified.");
  } finally {
    if (!installedHome) rmSync(home, { recursive: true, force: true });
  }
}
