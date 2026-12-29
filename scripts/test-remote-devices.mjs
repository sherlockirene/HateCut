// Two sessions deliberately reuse a tab id. No public network or user projects.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
const cli = process.argv[2] ?? "src-tauri/target/debug/podcastctl";
const dir = mkdtempSync(join(tmpdir(), "hc-devices-"));
const path = join(dir, "empty.podedit");
try {
  execFileSync(cli, ["--project", path, "project", "create"]);
  const child = spawn(cli, ["remote", "serve", "--project", path, "--control"], { timeout: 30000 });
  const closed = once(child, "close");
  try {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function command(op, id) {
      if (op) child.stdin.write(JSON.stringify({ op, id }) + "\n");
      const line = await lines.next();
      assert(!line.done, "control unavailable");
      const data = JSON.parse(line.value);
      assert(data.ok, data.error?.message);
      return data.result;
    }
    const first = await command();
    const [base, pin] = first.url.split("#");
    const send = (route, key, body) => fetch(base + route, {
      method: body || route === "pair" ? "POST" : "GET", body: JSON.stringify(body),
      headers: { "x-hatecut": key, "content-type": "application/json", "x-client": "same" },
    });
    const a = await (await send("pair", pin)).text();
    assert.equal(a.length, 64);
    const old = await command("invite");
    const invitation = await command("invite");
    assert.equal((await send("pair", old.url.split("#")[1])).status, 401);
    const responses = await Promise.all([1, 2].map(() => send("pair", invitation.url.split("#")[1])));
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 401]);
    const b = await responses.find(r => r.ok).text();
    assert(a !== b);
    const lease = async (key, action) => (await send("lease", key, action)).text();
    assert.equal(await lease(a, "take"), "mine");
    assert.equal(await lease(b, "check"), "busy");
    const { devices } = await command("list");
    assert.equal(devices.length, 2);
    assert(devices[0].editing && !devices[1].editing);
    assert(!JSON.stringify(devices).includes(a));
    const socket = new WebSocket(base.replace("http:", "ws:") + "events");
    await once(socket, "open");
    socket.send(JSON.stringify({ session: a }));
    await once(socket, "message", { signal: AbortSignal.timeout(4000) });
    const disconnected = once(socket, "close", { signal: AbortSignal.timeout(4000) });
    const result = await command("revoke", devices[0].id);
    assert.equal(result.devices.length, 1);
    assert.equal((await send("projects", a)).status, 401);
    assert.equal(await lease(b, "check"), "free");
    assert.equal((await send("projects", b)).status, 200);
    await disconnected;
    console.log("邀请替换、并发配对、同标识租约隔离、撤销、WebSocket 断开、其他设备继续访问通过");
  } finally { child.kill(); await closed; }
} finally { rmSync(dir, { recursive: true, force: true }); }
