import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const app = process.argv[2];
assert.equal(process.arch, "x64");
assert.equal(process.env.GITHUB_ACTIONS, "true");
const home = realpathSync(mkdtempSync(join(tmpdir(), "hatecut-intel-home-")));
const suffix = ["Contents", "MacOS"];
const appBin = join(app, ...suffix, "podcast-desktop");
const cli = join(app, ...suffix, "podcastctl");
const fence = '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(deny process-exec (regex #"/gh$"))';
const sandbox = "/usr/bin/sandbox-exec";
const env = { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin",
  HATECUT_INTEL_HOME_SMOKE: "1" };
const banner = "HATECUT_INTEL_ARTIFACT_HOME_READY";
try {
  const status = JSON.parse(execFileSync(sandbox, ["-p", fence, cli, "update", "check"],
    { env, cwd: home, timeout: 10000, encoding: "utf8" }));
  assert.equal(status.ok, true);
  assert.equal(status.result.channel, "disabled");
  assert.equal(status.result.available, false);
  await new Promise((resolve, reject) => {
    // Start the real bundled executable, not a dev server or a second WebView.
    const child = spawn(sandbox, ["-p", fence, appBin], { env, cwd: home, stdio: ["ignore", "pipe", "pipe"] });
    let ready = false, buffer = "", diagnostic = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 75000);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", text => { diagnostic = (diagnostic + text).slice(-1000); });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", text => {
      buffer += text;
      const lines = buffer.split("\n");
      buffer = lines.pop().slice(-256);
      if (lines.some(line => line.trim() === banner) && !ready) {
        ready = true;
        child.kill("SIGTERM");
      }
    });
    child.once("close", (_code, signal) => {
      clearTimeout(timer);
      if (ready && signal === "SIGTERM") resolve();
      else reject(new Error("内置首页未回报可见 DOM 两帧: " + diagnostic.trim()));
    });
    child.once("error", error => { clearTimeout(timer); reject(error); });
  });
  console.log("Intel bundle: update channel disabled, bundled WKWebView reached visible Home DOM and two frames.");
} finally {
  rmSync(home, { recursive: true, force: true });
}
