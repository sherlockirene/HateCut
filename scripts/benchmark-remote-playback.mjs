// A synthetic stereo recording, a real CLI host and Chrome Web Audio.
// Limit only preview responses to isolate the playback path from page startup.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const { chromium } = await import(process.env.HATECUT_BROWSER_DRIVER);
const cli = process.argv[2] ?? "src-tauri/target/debug/podcastctl";
const dir = mkdtempSync(join(tmpdir(), "hc-preview-"));
const project = join(dir, "sample.podedit");
const input = join(dir, "sample.wav");
const subtitle = join(dir, "sample.srt");
const items = join(dir, "items.json");
const args = ["--project", project];
const browser = await chromium.launch({ channel: "chrome", headless: true });
let host;
try {
  execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=60:sample_rate=48000", "-ac", "2", input]);
  const stamp = s => new Date(s * 1000).toISOString().slice(11, 19) + ",000";
  writeFileSync(subtitle, [0, 12, 13, 26, 27, 40, 41].map((s, i) =>
    (i + 1) + "\n" + stamp(s) + " --> " + stamp(s + 1) + "\n" + "甲乙丙丁戊己庚"[i]).join("\n\n") + "\n");
  writeFileSync(items, JSON.stringify([{ input, subtitle }]));
  execFileSync(cli, [...args, "project", "create"]);
  execFileSync(cli, [...args, "project", "ingest", "--apply", "--no-speech", "--input", items]);
  host = spawn(cli, [...args, "remote", "serve"], { timeout: 90000 });
  const [line] = await once(createInterface({ input: host.stdout }), "line", { signal: AbortSignal.timeout(8000) });
  const { url } = JSON.parse(line).result;
  const page = await browser.newPage({ viewport: { width: 390, height: 750 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(9000);
  await page.addInitScript(() => {
    const connect = AudioBufferSourceNode.prototype.connect;
    AudioBufferSourceNode.prototype.connect = function (out, ...args) {
      if (out === this.context.destination) {
        const meter = this.context.createAnalyser();
        connect.call(this, meter);
        const samples = new Float32Array(meter.fftSize);
        const timer = setInterval(() => {
          meter.getFloatTimeDomainData(samples);
          if (samples.some(x => Math.abs(x) > .001)) {
            window.signalAt = performance.now();
            clearInterval(timer);
          }
        }, 5);
        this.addEventListener("ended", () => clearInterval(timer));
      }
      return connect.call(this, out, ...args);
    };
    window.addEventListener("pointerdown", () => { window.signalAt = 0; window.tapAt = performance.now(); }, true);
  });
  const requests = [];
  await page.route("**/preview", async route => {
    const { start, end } = route.request().postDataJSON();
    try {
      const response = await route.fetch();
      const bytes = (await response.body()).length;
      await sleep(120 + bytes * 8 / 5000);
      if (page.isClosed()) return;
      await route.fulfill({ response });
      requests.push({ start, end, bytes, type: response.headers()["content-type"] });
    } catch (error) { if (!page.isClosed() && !route.request().failure()) throw error; }
  });
  await page.goto(url);
  await page.locator(".project-name").first().tap();
  const cues = page.locator(".ProseMirror .alignment-cue");
  await cues.first().waitFor();
  await sleep(1000);
  console.log("before tapping", requests);
  for (const index of [1, 2, 3, 4, 5, 6]) {
    const count = requests.length;
    await cues.nth(index).tap();
    await page.waitForFunction(() => window.signalAt > window.tapAt, null, { polling: 10 });
    const ms = await page.evaluate(() => Math.round(window.signalAt - window.tapAt));
    console.log(index, ms, requests.slice(count));
    await page.getByLabel("暂停播放", { exact: true }).tap();
    await sleep(400);
  }
  assert(requests.length);
  await page.close();
} finally {
  await browser.close();
  host?.kill();
  rmSync(dir, { recursive: true, force: true });
}
