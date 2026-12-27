// Use an isolated project and a synthetic tone. Never share an existing project.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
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
// An isolated HTTPS reverse proxy emulates a tunnel without a public listener.
async function proxyFor(url) {
  const { createServer } = await import("node:https");
  const { request } = await import("node:http");
  const cert = join(folder, "cert.pem");
  const key = join(folder, "key.pem");
  execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
    "-keyout",key,"-out",cert], { stdio: "ignore" });
  const proxy = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req,res) => {
    const upstream = request(new URL(url).origin + req.url, { method: req.method, headers: req.headers }, remote => {
      res.writeHead(remote.statusCode, remote.headers);
      remote.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  try {
    await browserTest("https://127.0.0.1:" + proxy.address().port + "/" + new URL(url).hash);
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
}
async function browserTest(url) {
  const { chromium } = await import(process.env.HATECUT_BROWSER_DRIVER);
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(6500);
    page.on("pageerror", error => console.error(error));
    await page.goto(url);
    await page.waitForSelector("#words span");
    assert.equal(await page.locator("#words").textContent(), "甲乙");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator("#words span").first().tap();
    await page.waitForFunction(() => +document.querySelector("#seek").value > 0.1);
    await page.locator("#play").tap();
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector("#words span").firstChild);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await page.locator("#remove").tap();
    await page.waitForFunction(() => document.querySelector("#words").textContent === "乙");
    await page.locator("summary").last().tap();
    await page.locator("#cuts button").first().tap();
    await page.waitForFunction(() => document.querySelector("#words").textContent === "甲乙");
    await page.reload();
    await page.waitForSelector("#words span");
    console.log("窄屏、点字播放、删除、恢复、刷新重连通过");
    page.on("dialog", item => item.accept());
    await page.locator("#audio").setInputFiles(join(folder,"test.wav"));
    await page.waitForFunction(() => document.querySelector("#new").textContent === "返回原项目");
    await page.locator("#new").tap();
    await page.waitForSelector("#words span");
    await page.context().setOffline(true);
    await page.waitForFunction(() => document.querySelector("#status").textContent.includes("连接中断"));
    await page.context().setOffline(false);
    await page.waitForFunction(() => document.querySelector("#status").textContent.includes("已连接"), null, { timeout: 12000 });
    console.log("浏览器上传、切换项目、断网后自动重连通过");
  } finally {
    await browser.close();
  }
}

async function smoke() {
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
  if (process.env.HATECUT_BROWSER_DRIVER) return await proxyFor(url);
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
  const exported = await send("export", key, (await read()).revision);
  assert.equal(exported.status, 200);
  assert.equal(Buffer.from(await exported.arrayBuffer()).subarray(0, 4).toString(), "RIFF");
  const upload = body => fetch(origin + "/upload", { method: "POST", headers: { "x-hatecut": key }, body });
  assert.equal((await upload("not audio")).status, 415);
  const file = await import("node:fs");
  const uploaded = await upload(file.readFileSync(input));
  assert.equal(uploaded.status, 200);
  const child = await uploaded.json();
  assert.notEqual(child.key, key);
  assert.equal((await send("document", child.key)).status, 200);
  assert.equal((await send("progress", child.key)).status, 200);
  assert.equal((await read()).words.length, 2);
  assert.equal((await upload(file.readFileSync(input))).status, 409);
  console.log("WAV 导出、上传格式校验、新工程隔离、进度接口通过");
} finally {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, "exit");
  }
  rmSync(folder, { recursive: true, force: true });
}
}
await smoke();
