// Use an isolated project and a synthetic tone. Never share an existing project.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";

const folder = mkdtempSync(join(tmpdir(), "hatecut-web-"));
const project = join(folder, "test.podedit");
const cli = process.argv[2] ?? "src-tauri/target/debug/podcastctl";
const args = ["--project", project];
const run = (...commands) => JSON.parse(execFileSync(cli, [...args, ...commands], { timeout: 20000 })).result;
let server;
try {
  const input = join(folder, "test.wav");
  const subtitle = join(folder, "test.srt");
  execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=6", input]);
  writeFileSync(subtitle, "1\n00:00:00,000 --> 00:00:02,000\n甲\n\n2\n00:00:03,000 --> 00:00:05,000\n乙\n");
  const items = join(folder, "items.json");
  writeFileSync(items, JSON.stringify([{ input, subtitle }]));
  run("project", "create");
  run("project", "ingest", "--apply", "--no-speech", "--input", items);
  server = spawn(cli, [...args, "remote", "serve"], { timeout: 60000 });
  const lines = createInterface({ input: server.stdout });
  const [line] = await Promise.race([once(lines, "line"), once(server, "exit").then(() => { throw Error("服务提前退出"); })]);
  const { url } = JSON.parse(line).result;
  const { origin, hash } = new URL(url);
  const send = (path, secret, body) => fetch(origin + "/" + path, {
    headers: { "x-hatecut": secret, "content-type": "application/json" },
    method: body ? "POST" : "GET", body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
  });
  assert.equal((await send("document", "invalid")).status, 401);
  const pair = () => send("pair", hash.slice(1), {});
  const key = await (await pair()).text();
  assert.equal(key.length, 64);
  assert.equal((await pair()).status, 401);
  const read = async () => (await send("document", key)).json();
  const doc = await read();
  assert.equal(doc.words.map(w => w.text).join(""), "甲乙");
  assert(!JSON.stringify(doc).includes(folder));
  console.log("配对、拒绝重放、文字稿读取通过");
  const audio = await send("preview", key, { revision: doc.revision, start: 0, end: 1000000 });
  assert.equal(audio.status, 200);
  assert.equal(Buffer.from(await audio.arrayBuffer()).subarray(0, 4).toString(), "RIFF");
  assert.equal((await send("preview", key, { revision: doc.revision, start: 0, end: 30000000 })).status, 400);
  const edit = async (revision, action) => send("edit", key, { revision, ...action });
  const del = { op: "delete", selection: [{ ...doc.words[0], from: 0, to: 1 }] };
  assert.equal((await edit(doc.revision, del)).status, 200);
  assert.equal((await edit(doc.revision, del)).status, 409);
  const cut = await read();
  assert.equal(cut.words.map(w => w.text).join(""), "乙");
  assert.equal((await edit(cut.revision, { op: "undo" })).status, 200);
  const undone = await read();
  assert.equal(undone.words.length, 2);
  assert.equal((await edit(undone.revision, { op: "redo" })).status, 200);
  const redone = await read();
  assert.equal((await edit(redone.revision, { op: "restore", id: redone.editTraces.find(t => t.kind === "delete").deleteId })).status, 200);
  assert.equal((await read()).words.length, 2);
  console.log("试听、精确删除、拒绝旧版本、撤销、重做、恢复通过");
} finally {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, "exit");
  }
  rmSync(folder, { recursive: true, force: true });
}
