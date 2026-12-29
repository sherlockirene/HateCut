// Explicit live test. macOS resolves the app data root under the temporary HOME.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

assert(process.platform === "darwin" && process.env.HATECUT_TEST_PUBLIC_TUNNEL === "1",
  "只在 macOS 隔离目录显式启用公网测试");
const cli = resolve(process.argv[2] ?? "src-tauri/target/debug/podcastctl");
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "hatecut-tunnel-")));
const project = join(cwd, "empty.podedit");
const options = { cwd, env: { ...process.env, HOME: cwd, USERPROFILE: cwd } };
const component = (mode) => JSON.parse(execFileSync(cli,
  ["remote", "cloudflare", "--mode", mode], { ...options, timeout: 350000 })).result;
try {
  assert.equal(component("status").present, false);
  execFileSync(cli, ["--project", project, "project", "create"], { ...options, timeout: 20000 });
  assert(component("install").installed);
  const server = spawn(cli, ["remote", "serve", "--mode", "cloudflare", "--project", project],
    { ...options, stdio: ["ignore", "pipe", "ignore"], timeout: 120000, killSignal: "SIGKILL" });
  const closed = once(server, "close");
  try {
    const lines = createInterface({ input: server.stdout });
    const line = await lines[Symbol.asyncIterator]().next();
    assert(!line.done, "共享服务提前结束");
    const data = JSON.parse(line.value);
    assert(data.ok, data.error?.message);
    const [base, pin] = data.result.url.split("#");
    assert(/^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/$/.test(base) && pin.length === 64);
    const request = (path, token) => fetch(base + path, {
      method: path === "pair" ? "POST" : "GET", redirect: "error",
      headers: token ? { "x-hatecut": token } : {}, signal: AbortSignal.timeout(12000),
    }).catch(() => { throw new Error("公网请求失败 " + path); });
    assert.equal((await request("projects")).status, 401);
    assert.equal((await request("pair", "invalid")).status, 401);
    const response = await request("pair", pin);
    assert.equal(response.status, 200);
    const key = await response.text();
    assert.equal(key.length, 64);
    assert.equal((await request("pair", pin)).status, 401);
    assert.equal((await request("projects", key)).status, 200);
  } finally {
    server.kill("SIGKILL");
    await closed;
    await sleep(1000);
    const commands = execFileSync("ps", ["-Ao", "command"], { encoding: "utf8" });
    assert(!commands.includes(join(cwd, "Library", "Application Support")), "连接器未退出");
  }
  assert.equal(component("remove").present, false);
  console.log("公网探针、拒绝未授权访问、单次配对、项目访问、强制退出和移除组件通过");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
