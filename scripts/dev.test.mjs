import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopPids, developmentPids, waitUntil } from "./dev-support.mjs";

const tauriRun = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/cli/main.js", () => ({ default: { run: tauriRun } }));
vi.mock("node:child_process", async (original) => ({
  ...await original(),
  execFileSync: vi.fn((program, args) => program === "cargo" && args?.[0] === "metadata"
    ? JSON.stringify({ target_directory: "/synthetic/target" }) : ""),
  execSync: vi.fn(),
}));
vi.mock("./native-speech/dev-worker.mjs", () => ({ prepareDevSpeech: vi.fn(() => ({})) }));
vi.mock("node:net", () => ({
  createServer: () => ({
    once() {},
    listen(_port, _hostname, ready) { ready(); },
    close(ready) { ready(true); },
  }),
}));

test("only target the exact desktop executable including paths with spaces", () => {
  assert.deepEqual(desktopPids(` 15 /项目/Podcast Editor.app/Contents/MacOS/podcast-desktop
 16 /bin/podcastctl
 17 /usr/bin/node
 18 /tmp/podcast-desktop-helper
 19 podcast-desktop
 20 /tmp/my-podcast-desktop`), [15, 19]);
});

test("development restart never closes an installed bundle", () => {
  assert.deepEqual(developmentPids(` 15 /Applications/HateCut.app/Contents/MacOS/podcast-desktop
 16 /synthetic/target/debug/podcast-desktop
 17 target/debug/podcast-desktop
 18 /elsewhere/target/debug/podcast-desktop`, "/synthetic/target"), [16, 17]);
});

function runCargoFixture(args, fail = "") {
  const dir = mkdtempSync(join(tmpdir(), "hatecut-dev-cargo-"));
  try {
    const log = join(dir, "args");
    const target = join(dir, "custom target");
    writeFileSync(join(dir, "cargo"), `#!/bin/bash
printf '%s\\0' "$CARGO_TARGET_DIR" "$@" 'END' >> "$CARGO_LOG"
if [[ "$1" == "$CARGO_FAIL" ]]; then echo 'cargo failed' >&2; exit 41; fi
`, { mode: 0o700 });
    const runner = fileURLToPath(new URL("dev-cargo.sh", import.meta.url));
    const result = spawnSync(runner, args, {
      encoding: "utf8", env: { PATH: dir + ":/bin:/usr/bin", CARGO_LOG: log, CARGO_TARGET_DIR: target, CARGO_FAIL: fail },
    });
    return { result, target, calls: readFileSync(log, "utf8").split("END\0").filter(Boolean).map(entry => entry.slice(0, -1).split("\0")) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
test("never proceed after a refused close or a busy port", async () => {
  await assert.rejects(waitUntil(() => false, "busy", 0), /busy/);
  let count = 0;
  await waitUntil(() => ++count === 2, "busy");
  assert.equal(count, 2);
});
test("desktop dev launches Vite through a separate command", () => {
  const read = name => JSON.parse(readFileSync(new URL("../"+name, import.meta.url)));
  const {scripts} = read("package.json");
  assert.equal(scripts.dev, "bash scripts/with-source-tools.sh desktop node scripts/dev.mjs");
  assert.equal(read("src-tauri/tauri.conf.json").build.beforeDevCommand, "pnpm run dev:web");
  assert.equal(scripts["dev:web"], "bash scripts/with-source-tools.sh node vite");
});

test("ordinary desktop dev configures a Cargo runner that prepares the sibling CLI", async () => {
  const originalArgs = process.argv;
  process.argv = ["node", "scripts/dev.mjs", "--features", "editor-test-timing", "--", "--", "项目 路径"];
  vi.stubEnv("PATH", process.env.PATH);
  vi.stubEnv("HATECUT_AGENT_WORKSPACE", undefined);
  try {
    await import("./dev.mjs");
    await vi.waitFor(() => assert.equal(tauriRun.mock.calls.length, 1));
    const [argv, name] = tauriRun.mock.calls[0];
    assert.equal(name, "pnpm dev");
    assert.equal(process.env.HATECUT_AGENT_WORKSPACE, "1");
    assert.deepEqual(argv.slice(0, 2), ["dev", "--config"]);
    assert.match(JSON.parse(argv[2]).build.runner, /\/scripts\/dev-cargo\.sh$/);
    assert.deepEqual(argv.slice(3), ["--features", "editor-test-timing", "--", "--", "项目 路径"]);
  } finally {
    process.argv = originalArgs;
    vi.unstubAllEnvs();
  }
});

test("Windows development restart requires the Cargo executable path in this session", async () => {
  vi.resetModules();
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  vi.stubEnv("PATH", process.env.PATH);
  vi.stubEnv("HATECUT_AGENT_WORKSPACE", undefined);
  vi.stubEnv("HATECUT_DEV_EXECUTABLE", undefined);
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    await import("./dev.mjs");
    await vi.waitFor(() => assert.ok(process.env.HATECUT_DEV_EXECUTABLE));
    assert.equal(process.env.HATECUT_DEV_EXECUTABLE, join("/synthetic/target", "debug", "podcast-desktop.exe"));
    const script = vi.mocked(execFileSync).mock.calls.findLast(([program]) => program === "powershell.exe")[1].at(-1);
    assert.ok(script.includes("$_.SessionId -eq $session -and $_.Path -eq $env:HATECUT_DEV_EXECUTABLE"));
  } finally {
    Object.defineProperty(process, "platform", platform);
    vi.unstubAllEnvs();
  }
});

test("prepare the CLI in the same Cargo graph; only the desktop receives app arguments", () => {
  const options = ["--no-default-features", "--features", "startup-diagnostics,editor-test-timing",
    "--target", "x86_64-apple-darwin", "--profile", "release", "--color", "always"];
  const appArgs = ["--", "项目 路径", "--target", "aarch64-apple-darwin"];
  const { result, target, calls } = runCargoFixture(["run", ...options, ...appArgs]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls, [
    [target, "build", "--locked", "--bin", "podcastctl", ...options],
    [target, "run", "--locked", ...options, ...appArgs],
  ]);
});

test("CLI failure prevents desktop launch; explicit frozen mode and non-run commands are preserved", () => {
  const failed = runCargoFixture(["run", "--frozen", "--"], "build");
  assert.equal(failed.result.status, 41, failed.result.stderr);
  assert.match(failed.result.stderr, /cargo failed/);
  assert.deepEqual(failed.calls, [[failed.target, "build", "--bin", "podcastctl", "--frozen"]]);
  const passthrough = runCargoFixture(["metadata", "--locked", "--format-version=1"]);
  assert.equal(passthrough.result.status, 0, passthrough.result.stderr);
  assert.deepEqual(passthrough.calls, [[passthrough.target, "metadata", "--locked", "--format-version=1"]]);
});
