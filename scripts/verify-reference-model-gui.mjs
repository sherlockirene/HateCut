import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const [candidate, fixture] = process.argv.slice(2);
const root = realpathSync(process.env.RUNNER_TEMP);
const accepted = realpathSync(fixture);
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.equal(process.env.GITHUB_REPOSITORY, "sherlockirene/HateCut");
assert.equal(process.env.HATECUT_REFERENCE_BUILD_CHECK, "1");
assert.equal(dirname(accepted), root);
assert.match(basename(accepted), /^hatecut-reference-gui-/);
const profile = '(version 1)(allow default)(deny process-exec (regex #"/gh$"))';
const app = join(realpathSync(candidate), "Contents/MacOS/podcast-desktop");
const idle = ms => new Promise(resolve => setTimeout(resolve, ms));

async function verify(home, mode, seconds) {
  const receipt = join(home, "reference-gui.txt");
  rmSync(receipt, { force: true });
  const child = spawn("/usr/bin/sandbox-exec", ["-p", profile, app], {
    cwd: home, stdio: "inherit",
    env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", LC_ALL: "en_US.UTF-8",
      RUNNER_TEMP: root, GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "sherlockirene/HateCut",
      HATECUT_REFERENCE_GUI_TEST: "1", HATECUT_REFERENCE_GUI_MODE: mode },
  });
  let failed;
  child.on("error", error => { failed = error; });
  const closed = new Promise(resolve => child.once("close", resolve));
  try {
    let prior = "";
    for (let n = 0; n < seconds; n++) {
      await idle(1000);
      if (failed) throw failed;
      assert.equal(child.exitCode, null, "Desktop exited before GUI verification");
      let phase;
      try { phase = readFileSync(receipt, "utf8"); }
      catch (error) { if (error.code === "ENOENT") continue; throw error; }
      if (!phase || phase === prior) continue;
      prior = phase;
      console.log("Reference desktop GUI:", mode, phase);
      assert.ok(!phase.startsWith("fail-"), phase);
      if (phase === "passed") return;
    }
    throw new Error("Timed out before actual GUI model verification: " + mode);
  } finally {
    child.kill("SIGTERM");
    await Promise.race([closed, idle(5_000)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}

const deferred = mkdtempSync(join(root, "hatecut-reference-gui-"));
try {
  await verify(deferred, "dismiss", 70);
  await verify(deferred, "dismissed", 70);
  await verify(accepted, "install", 540);
  await verify(accepted, "accepted", 70);
} finally {
  rmSync(deferred, { recursive: true, force: true });
}
