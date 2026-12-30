// Use an isolated project and a synthetic tone. Never share an existing project.
import { verifyUpload } from "./remote-upload.mjs";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";

const longForm = Boolean(process.env.HATECUT_BROWSER_DRIVER) && process.env.HATECUT_TEST_LONG === "1";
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
  let dropped = false;
  let lostUpload = false;
  const proxy = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req,res) => {
    const upstream = request(new URL(url).origin + req.url, { method: req.method, headers: req.headers }, remote => {
      // Lose the first successful delete reply after commit. The UI must read the receipt.
      if (!dropped && req.url === "/edit" && remote.statusCode === 200) {
        dropped = true;
        remote.resume();
        res.destroy();
        return;
      }
      if (!lostUpload && req.url === "/upload" && remote.statusCode === 200) {
        lostUpload = true;
        remote.resume();
        res.destroy();
        return;
      }
      res.writeHead(remote.statusCode, remote.headers);
      remote.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  const { connect } = await import("node:net");
  proxy.on("upgrade", (req, socket, head) => {
    const upstream = connect(+new URL(url).port, "127.0.0.1");
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.write("GET /events HTTP/1.1\r\n" +
      Object.entries(req.headers).map(([k,v]) => k + ": " + v).join("\r\n") + "\r\n\r\n");
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  try {
    await browserTest("https://127.0.0.1:" + proxy.address().port + "/" + new URL(url).hash);
    if (!longForm) { assert(dropped); assert(lostUpload); }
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
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    // Also catch desktop IPC attempts whose rejected promises are handled by UI code.
    page.on("console", msg => {
      if (msg.text().startsWith("Unexpected desktop IPC:")) errors.push(msg.text());
    });
    let notices = 0;
    page.on("websocket", socket => socket.on("framereceived", () => notices++));
    // Observe the real decoded signal in the output graph, not only the UI clock.
    await page.addInitScript(() => {
      window.__TAURI_INTERNALS__ = {
        invoke(command) {
          console.error("Unexpected desktop IPC: " + command);
          return Promise.reject(new Error("Desktop IPC unavailable"));
        },
      };
      const connect = AudioBufferSourceNode.prototype.connect;
      AudioBufferSourceNode.prototype.connect = function (destination, ...args) {
        if (destination === this.context.destination) {
          const meter = this.context.createAnalyser();
          connect.call(this, meter);
          const samples = new Float32Array(meter.fftSize);
          const timer = setInterval(() => {
            meter.getFloatTimeDomainData(samples);
            if (samples.some(value => Math.abs(value) > .001)) window.audioSignal = true;
            if (window.audioSignal) clearInterval(timer);
          }, 60);
          this.addEventListener("ended", () => clearInterval(timer));
        }
        return connect.call(this, destination, ...args);
      };
    });
    let progressAttempts = 0;
    await page.route("**/progress", route => ++progressAttempts === 1 ? route.abort("connectionreset") : route.continue());
    await page.goto(url);
    await page.locator(".project-name").first().tap();
    const body = page.locator(".ProseMirror");
    await body.waitFor();
    const fresh = page.waitForResponse(response => response.url().endsWith("/progress") && response.ok());
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await fresh;
    assert(progressAttempts >= 2);
    if (longForm) {
      await body.locator(".piece").last().waitFor({ state: "attached" });
      await page.getByRole("button", { name: "展开波形" }).tap();
      await page.waitForTimeout(500);
      const cdp = await page.context().newCDPSession(page);
      const ruler = await page.locator(".track-ruler").boundingBox();
      const y = ruler.y + 15;
      const send = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x ? [{ x, y }] : [] });
      await page.evaluate(() => {
        const clock = document.querySelector(".transport-time strong");
        window.mismatches = [];
        new MutationObserver(() => {
          const seconds = clock.title.split(":").reduce((n, part) => n * 60 + Number(part), 0);
          const text = document.querySelector(".ProseMirror [data-playhead]")?.textContent;
          const index = Number(text?.match(/^第(\d+)句/)?.[1]);
          if (!(seconds >= index * 2 - .001 && seconds <= index * 2 + 2.001))
            window.mismatches.push({ seconds, index });
        }).observe(clock, { attributes: true, attributeFilter: ["title"] });
      });
      const inspect = () => page.evaluate(() => {
        const pane = document.querySelector(".editor-manuscript");
        const marker = pane.querySelector("[data-playhead]");
        const rect = marker?.getBoundingClientRect();
        return { text: marker?.textContent, y: rect?.top, h: rect?.height, header: pane.querySelector(".manuscript-chrome").getBoundingClientRect().bottom,
          bottom: pane.getBoundingClientRect().bottom, scroll: pane.scrollTop, max: pane.scrollHeight - pane.clientHeight,
          time: document.querySelector(".transport-time strong").title, count: pane.querySelectorAll("p").length };
      });
      for (const input of ["touch", "mouse"]) {
        const x0 = ruler.x + 15;
        if (input === "touch") await send("touchStart", x0);
        else { await page.mouse.move(x0, y); await page.mouse.down(); }
        for (const f of [.2105, .7505, .4505, .1205, .9005, .3405]) {
          const x = ruler.x + f * ruler.width;
          if (input === "touch") await send("touchMove", x);
          else await page.mouse.move(x, y);
          await page.waitForFunction(fraction => {
            const time = document.querySelector(".transport-time strong").title;
            return Math.abs(time.split(":").reduce((n, p) => 60 * n + Number(p), 0) - fraction * 1800) < 6;
          }, f);
          const state = await inspect();
          assert(state.y >= state.header && state.y < state.bottom && state.scroll < state.max, JSON.stringify(state));
        }
        if (input === "touch") await send("touchEnd");
        else await page.mouse.up();
        await page.waitForTimeout(600);
        const final = await inspect();
        assert(final.text.startsWith("第306句") && final.y >= final.header && final.y < final.bottom, JSON.stringify(final));
      }
      assert.deepEqual(await page.evaluate(() => window.mismatches), []);
      const windows = [];
      await page.route("**/preview", async route => {
        windows.push(route.request().postDataJSON());
        if (windows.length === 1) return route.abort("connectionreset");
        await new Promise(resolve => setTimeout(resolve, 450));
        await route.continue();
      });
      await page.locator(".transport-play").tap();
      await page.waitForFunction(() => window.audioSignal, null, { timeout: 12000 });
      await page.waitForTimeout(7000);
      assert.deepEqual(windows[0], windows[1]);
      assert(windows.some(range => range.start === windows[0].end));
      assert(windows.every(range => range.end - range.start <= 6000000));
      await page.getByLabel("暂停播放", { exact: true }).tap();
      console.log("半小时素材断线重试、延迟预取和跨分段播放通过");
      assert.deepEqual(errors, []);
      console.log("半小时长文稿触摸和鼠标拖动、逐次时间与正文匹配、松手定位通过");
      return;
    }
    const words = value => page.waitForFunction(expected => Array.from(document.querySelectorAll(".ProseMirror .piece .alignment-cue"), el => el.textContent).join("") === expected, value);
    await words("甲乙丙丁戊己庚");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    async function miniBar() {
      await page.waitForFunction(() => {
        const bar = document.querySelector("[data-touch-wave].is-compact");
        return bar && bar.clientHeight > 0 && bar.clientHeight <= 56;
      }, null, { timeout: 1800 });
      const widthAvailable = await page.evaluate(() => innerWidth);
      const boxes = await page.evaluate(() => [".transport-play", "#timeline-audio", ".editor-wave-button"]
        .map(selector => document.querySelector(selector).getBoundingClientRect().toJSON()));
      assert(boxes[0].width >= 42 && boxes[1].width >= widthAvailable - 112 && boxes[2].width >= 40);
      for (const [i, box] of boxes.entries()) {
        assert(box.left >= 0 && box.right <= await page.evaluate(() => innerWidth + 1));
        if (i) assert(box.left >= boxes[i - 1].right - 1);
      }
      assert.equal(await page.locator(".track-ruler").isVisible(), false);
      assert.match(await page.locator(".transport-time strong").innerText(), /^\d\d:\d\d$/);
    }
    async function checkDock(selector) {
      await page.waitForFunction(selector => {
        const rect = document.querySelector(selector)?.getBoundingClientRect();
        return rect && rect.height > 70 && rect.bottom <= innerHeight + 1 &&
          document.querySelector(".editor-manuscript").getBoundingClientRect().bottom <= rect.top + 1;
      }, selector, { timeout: 1800 });
      assert.equal(await page.locator(".editor-transport").isVisible(), false);
    }
    await miniBar();
    assert.equal(await page.locator(".editor-status").evaluate(el => el.clientHeight), 0);
    for (const width of [320, 375, 390, 430, 768]) {
      await page.setViewportSize({ width, height: 740 });
      await miniBar();
      const pane = page.locator(".editor-manuscript");
      await page.waitForFunction(() => document.querySelector(".editor-manuscript").clientWidth >= innerWidth - 8);
      await pane.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
      const before = await pane.boundingBox();
      for (const name of ["显示侧栏", "语音核对"]) {
        await page.getByRole("button", { name, exact: true }).tap();
        const drawer = page.locator("dialog.editor-drawer[open]");
        await drawer.waitFor({ timeout: 1300 });
        if (name === "语音核对") {
          await drawer.getByRole("tab", { name: "剪辑痕迹" }).tap();
          await drawer.getByRole("tab", { name: "语音核对" }).tap();
        }
        assert.deepEqual(await pane.boundingBox(), before);
        await drawer.getByRole("button", { name: "关闭面板" }).tap();
        await drawer.waitFor({ state: "hidden" });
      }
    }
    // Switching back to the wide layout restores a real column without losing the manuscript.
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForFunction(() => document.querySelector("#editor-library-content")?.clientWidth > 140);
    assert.equal(await page.locator(".wave-point-buttons").count(), 1);
    assert(await page.locator(".track-ruler").isVisible());
    assert.match(await page.locator(".transport-time strong").innerText(), /\.\d{3}$/);
    assert.equal(await body.evaluate(el => el.isContentEditable), true);
    assert.equal(await page.locator("dialog.editor-drawer").count(), 0);
    await words("甲乙丙丁戊己庚");
    const marker = body.locator("[data-playhead]");
    // Check before releasing the mouse. A successful seek after release alone
    // does not prove the manuscript and the preview clock move together.
    const desktopRuler = await page.locator(".track-ruler").boundingBox();
    const rulerY = desktopRuler.y + desktopRuler.height / 2;
    await page.mouse.move(desktopRuler.x + desktopRuler.width * .05, rulerY);
    await page.mouse.down();
    await page.mouse.move(desktopRuler.x + desktopRuler.width * .54, rulerY);
    await page.waitForFunction(() => document.querySelector(".transport-time strong")?.textContent.startsWith("00:07."), null, { timeout: 1600 });
    await page.waitForFunction(() => document.querySelector("[data-playhead]")?.textContent === "己", null, { timeout: 1500 });
    await page.mouse.move(desktopRuler.x + desktopRuler.width * .25, rulerY);
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector(".transport-time strong")?.textContent.startsWith("00:03."));
    await page.waitForFunction(() => document.querySelector("[data-playhead]")?.textContent === "乙丙丁", null, { timeout: 1500 });
    // Inject a late browser selection while our handles or drag own the gesture.
    async function staleSelection() {
      await body.evaluate(root => {
        const range = document.createRange();
        range.selectNodeContents(root);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      });
      await page.waitForFunction(() => window.getSelection().isCollapsed, null, { timeout: 1100 });
    }
    const middle = await body.locator(".alignment-cue").nth(1).boundingBox();
    await page.mouse.move(middle.x + middle.width / 2, middle.y + middle.height / 2);
    await page.mouse.down();
    await staleSelection();
    await page.mouse.up();
    assert.equal(await body.locator("[data-selected-id]").count(), 0);
    await body.locator(".alignment-cue").first().evaluate(el => {
      window.getSelection().setBaseAndExtent(el.firstChild, 0, el.firstChild, 1);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    const dragPiece = body.locator("[data-selected-id]").first();
    await dragPiece.waitFor({ timeout: 1600 });
    await staleSelection();
    assert.equal(await dragPiece.textContent(), "甲");
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 375, height: 720 });
    await page.waitForFunction(() => document.querySelector(".editor-manuscript").clientWidth >= 367);
    assert.equal(await page.locator(".wave-point-buttons").count(), 0);
    await body.locator(".alignment-cue").first().tap();
    await page.waitForFunction(() => window.audioSignal === true);
    await page.waitForFunction(() => document.querySelector('.transport-play[aria-label="暂停播放"]'));
    await page.waitForFunction(() => /00:0[78]\.\d{3}/.test(document.querySelector(".transport-time strong").title), null, { timeout: 12500 });
    await page.waitForFunction(() => ["己", "庚"].includes(document.querySelector("[data-playhead]")?.textContent),
      null, { timeout: 1000 });
    // Long press during playback must stop it, without seeking or starting another preview.
    const touch = await page.context().newCDPSession(page);
    async function press(point, type) {
      await touch.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
    }
    const cue = body.locator(".alignment-cue").first();
    const multi = await body.locator(".alignment-cue").nth(1).boundingBox();
    await press({ x: multi.x + multi.width / 2, y: multi.y + multi.height / 2 }, "touchStart");
    await page.waitForTimeout(560);
    await press(null, "touchEnd");
    await page.getByLabel("起点前移一字").waitFor({ timeout: 1800 });
    assert.deepEqual(await body.locator("[data-selected-id]").allTextContents(), ["丙"]);
    await page.getByRole("button", { name: "试听所选", exact: true }).waitFor({ timeout: 1200 });
    assert.equal(await page.locator(".transport-play").getAttribute("aria-label"), "播放当前音频");
    await checkDock(".selection-dock");
    const more = page.getByRole("button", { name: "更多", exact: true });
    await more.tap();
    await checkDock(".selection-dock");
    await page.getByRole("button", { name: "修正文稿", exact: true }).tap();
    await page.getByLabel("校正文字").waitFor();
    await checkDock(".selection-dock");
    await page.locator(".text-correction").getByText("取消", { exact: true }).tap();
    await more.tap();
    await page.getByRole("button", { name: "加标记", exact: true }).tap();
    await page.getByLabel("说明", { exact: true }).waitFor();
    await checkDock(".selection-dock");
    await page.locator(".mark-form").getByText("取消", { exact: true }).tap();
    await page.getByLabel("显示侧栏").tap();
    await page.getByRole("tab", { name: "素材" }).tap();
    await page.locator(".library-asset summary").first().tap();
    assert.equal(await page.locator(".library-track-drag").count(), 6);
    assert.equal(await page.locator(".asset-list [draggable=true]").count(), 0);
    assert.equal(await page.getByLabel("添加素材或项目").count(), 0);
    const trackMenu = page.locator(".library-track-menu > summary").last();
    assert((await trackMenu.boundingBox()).width >= 44);
    assert((await page.locator(".library-track-drag").last().boundingBox()).height >= 44);
    await trackMenu.tap();
    await page.locator(".library-track-menu[open] button").first().waitFor();
    await trackMenu.tap();
    const source = page.waitForRequest(r => r.url().endsWith("/source"));
    await page.locator(".library-track-drag").last().tap();
    assert.equal((await source).postDataJSON().stream, 5);
    await page.waitForFunction(() => document.querySelector(".asset-list audio")?.readyState >= 2);
    await page.locator(".asset-list audio").evaluate(audio => audio.pause());
    await page.getByLabel("关闭面板").tap();
    assert.deepEqual(await body.locator("[data-selected-id]").allTextContents(), ["丙"]);
    await page.touchscreen.tap(180, 265);
    await page.getByLabel("起点前移一字").waitFor({ state: "hidden" });
    // Force a gap between marks and enough scroll extent even on a short fixture.
    const pane = page.locator(".editor-manuscript");
    async function scrollExtent(enabled) {
      await body.evaluate((el, on) => { el.style.minHeight = on ? "110vh" : ""; }, enabled);
    }
    const firstPiece = body.locator("[data-piece]").first();
    await firstPiece.evaluate(el => { el.style.marginRight = "12px"; });
    await scrollExtent(true);
    const a = await cue.boundingBox();
    const gap = { x: a.x + a.width + 4, y: a.y + a.height / 2 };
    assert(await page.evaluate(({ x, y }) => !document.elementFromPoint(x, y).closest("[data-piece]"), gap));
    await press(gap, "touchStart");
    await page.waitForTimeout(500);
    await press(null, "touchEnd");
    await page.getByLabel("起点前移一字").waitFor({ timeout: 1400 });
    assert.deepEqual(await body.locator("[data-selected-id]").allTextContents(), ["甲"]);
    assert.equal(await body.evaluate(el => el.isContentEditable), false);
    async function scrollAndReturn() {
      const box = await pane.boundingBox();
      const start = { x: box.x + box.width * .75, y: box.y + box.height * .62 };
      await press(start, "touchStart");
      for (let i = 1; i <= 6; i++) {
        await press({ x: start.x, y: start.y - i * 20 }, "touchMove");
      }
      await page.waitForTimeout(160);
      await press(null, "touchEnd");
      await page.waitForFunction(() => document.querySelector(".editor-manuscript").scrollTop > 30, null, { timeout: 1200 });
      await pane.evaluate(el => el.scrollTop = 0);
      await page.waitForTimeout(140);
    }
    await scrollAndReturn();
    assert.deepEqual(await body.locator("[data-selected-id]").allTextContents(), ["甲"]);
    await staleSelection();
    await page.touchscreen.tap(180, 265);
    await firstPiece.evaluate(el => { el.style.marginRight = ""; });
    await scrollExtent(false);
    await page.getByLabel("起点前移一字").waitFor({ state: "hidden" });
    const rect = await cue.boundingBox();
    let previews = 0;
    page.on("request", request => { if (request.url().endsWith("/preview")) previews++; });
    await press({ x: rect.x + 6, y: rect.y + 8 }, "touchStart");
    await page.waitForTimeout(290);
    await press(null, "touchEnd");
    await page.waitForTimeout(200);
    assert.equal(previews, 0);
    assert.equal(await page.getByLabel("暂停播放", { exact: true }).count(), 0);
    await press({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, "touchStart");
    await page.waitForTimeout(560);
    await press(null, "touchEnd");
    const selected = () => body.locator("[data-selected-id]").allTextContents();
    await page.getByLabel("终点后移一字").waitFor({ timeout: 1600 });
    await staleSelection();
    assert.deepEqual(await selected(), ["甲"]);
    const handle = await page.getByLabel("拖动选区终点").boundingBox();
    const second = await body.locator(".alignment-cue").nth(1).boundingBox();
    assert(handle.width >= 52 && handle.height >= 48);
    const grab = { x: handle.x + handle.width / 2 + 23, y: handle.y + handle.height / 2 + 8 };
    // Cancellation must unlock the handle even if capture loss never reaches React.
    await page.evaluate(() => window.addEventListener("lostpointercapture",
      event => event.stopImmediatePropagation(), { capture: true, once: true }));
    const lens = page.locator(".range-loupe");
    async function checkLens(side, finger) {
      await lens.waitFor({ timeout: 1200 });
      assert.equal(await lens.getAttribute("data-side"), side);
      const rect = await lens.boundingBox();
      assert(rect.x >= 0 && rect.x + rect.width <= page.viewportSize().width && rect.y >= 0);
      assert(rect.y + rect.height < finger.y || rect.y > finger.y);
      assert.equal(await lens.evaluate(el => getComputedStyle(el).pointerEvents), "none");
    }
    await press(grab, "touchStart");
    await checkLens("end", grab);
    await press(null, "touchCancel");
    await lens.waitFor({ state: "detached", timeout: 1000 });
    await press(grab, "touchStart");
    await press({ x: grab.x + second.width / 3, y: grab.y + 3 }, "touchMove");
    await page.waitForTimeout(140);
    await checkLens("end", grab);
    assert((await lens.textContent()).includes("乙"));
    await press(null, "touchEnd");
    await lens.waitFor({ state: "detached", timeout: 1000 });
    assert.deepEqual(await selected(), ["甲", "乙"]);
    // Re-grab near both edges without pausing before release.
    for (const dx of [-26, 26]) {
      const knob = await page.getByLabel("拖动选区终点").boundingBox();
      const edge = { x: knob.x + knob.width / 2 + dx, y: knob.y + knob.height / 2 };
      await press(edge, "touchStart");
      await press({ ...edge, x: edge.x + Math.sign(dx) * second.width / 3 }, "touchMove");
      await press(null, "touchEnd");
      await page.waitForTimeout(90);
      assert.equal((await selected()).join(""), dx < 0 ? "甲" : "甲乙");
    }
    await page.getByLabel("终点前移一字").tap();
    assert.deepEqual(await selected(), ["甲"]);
    await page.getByLabel("终点后移一字").tap();
    assert.deepEqual(await selected(), ["甲", "乙"]);
    await page.getByLabel("起点后移一字").tap();
    assert.deepEqual(await selected(), ["乙"]);
    await page.getByLabel("起点前移一字").tap();
    await page.getByLabel("终点前移一字").tap();
    assert.deepEqual(await selected(), ["甲"]);
    // Reflow with an active selection. Drag down a line and back to the original endpoint.
    await body.evaluate(el => { el.style.width = "4.4em"; });
    await page.waitForTimeout(140);
    const rowOne = await cue.boundingBox();
    const rowTwo = await body.getByText("戊", { exact: true }).first().boundingBox();
    assert(rowTwo.y > rowOne.y);
    for (const direction of [1, -1]) {
      const knob = await page.getByLabel("拖动选区终点").boundingBox();
      const start = { x: knob.x + knob.width / 2, y: knob.y + knob.height / 2 };
      await press(start, "touchStart");
      await press({ x: start.x + direction * (rowTwo.x + rowTwo.width - rowOne.x - rowOne.width),
        y: start.y + direction * (rowTwo.y - rowOne.y) }, "touchMove");
      await press(null, "touchEnd");
      await page.waitForTimeout(110);
      assert.equal((await selected()).join(""), direction === 1 ? "甲乙丙丁戊" : "甲");
    }
    await body.evaluate(el => { el.style.width = ""; });
    assert.equal(previews, 0);
    await page.getByTitle("删除所选文字和音频").tap();
    await words("乙丙丁戊己庚");
    await page.waitForFunction(() => document.querySelector(".transport-time > span")?.title.includes("00:12.000"));
    await page.locator('button[aria-label^="撤销"]').tap();
    await words("甲乙丙丁戊己庚");

    async function holdAt(box, fraction = .5) {
      await press({ x: box.x + box.width * fraction, y: box.y + box.height / 2 }, "touchStart");
      await page.waitForTimeout(520);
      await press(null, "touchEnd");
    }
    await holdAt(await body.getByText("戊", { exact: true }).first().boundingBox());
    await page.getByLabel("终点后移一字").tap();
    await page.getByLabel("终点后移一字").tap();
    assert.equal((await selected()).join(""), "戊己庚");
    await page.getByTitle("删除所选文字和音频").tap();
    await words("甲乙丙丁");
    const deleted = body.locator('[data-edit-trace="delete"] del').first();
    const deletedMarker = body.locator('[data-edit-trace="delete"]').first();
    await deletedMarker.waitFor();
    assert(!await deleted.isVisible());
    const density = async name => {
      await page.getByRole("button", { name:"剪辑痕迹", exact:true }).tap();
      await page.getByRole("group",{name:"剪辑痕迹显示"}).getByRole("button",{name,exact:true}).tap();
    };
    await density("完整");
    await deleted.waitFor();
    await density("隐藏");
    await deletedMarker.waitFor({state:"detached"});
    await density("简洁");
    const dot = deletedMarker.getByRole("button",{name:"展开删除痕迹"});
    await dot.focus();
    await page.keyboard.press("Enter");
    await deleted.waitFor();
    await page.keyboard.press("Escape");
    await dot.waitFor();
    await dot.tap();
    await deleted.waitFor();
    const detail = page.getByRole("dialog",{name:"剪辑痕迹详情"});
    await detail.waitFor();
    assert(await detail.evaluate(el => el.hasAttribute("data-trace-dock")));
    await detail.getByRole("button",{name:"试听原音",exact:true}).waitFor();
    assert(await deleted.isVisible());
    assert.equal(await deleted.textContent(), "戊己庚");
    await page.waitForFunction(() => document.querySelector(".transport-time > span")?.title.includes("00:11.000"));
    const deletedBox = await deleted.boundingBox();
    // A fixed descendant of a clipped review layer cannot reach the reserved dock.
    await page.locator(".speech-review-host").evaluate(el => { el.style.contain = "paint"; });
    await holdAt(deletedBox);
    const restore = page.getByRole("button", { name: "恢复所选文字和音频", exact: true });
    await restore.waitFor({ timeout: 2000 });
    await checkDock(".speech-review-popover:has(.trace-touch-tools)");
    assert(await restore.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }));
    const traceText = async () => (await body.locator("[data-trace-selection]").allTextContents()).join("");
    assert.equal(await traceText(), "己");
    assert.deepEqual(await selected(), []);
    await staleSelection();
    await scrollExtent(true);
    await scrollAndReturn();
    assert.equal(await traceText(), "己");
    await scrollExtent(false);
    const leftHandle = await page.getByLabel("拖动选区起点").boundingBox();
    const finger = { x: leftHandle.x + leftHandle.width / 2, y: leftHandle.y + leftHandle.height / 2 };
    await press(finger, "touchStart");
    await press({ ...finger, x: finger.x - deletedBox.width / 3 }, "touchMove");
    await page.waitForTimeout(130);
    await checkLens("start", finger);
    assert.equal((await lens.locator("mark").allTextContents()).join(""), "戊己");
    await press(null, "touchEnd");
    await lens.waitFor({ state: "detached", timeout: 1000 });
    assert.equal(await traceText(), "戊己");
    await page.getByLabel("起点前移一字").tap();
    assert.equal(await traceText(), "戊己");
    await page.getByLabel("起点后移一字").tap();
    assert.equal(await traceText(), "己");
    await restore.tap();
    await words("甲乙丙丁己");
    await page.reload();
    await words("甲乙丙丁己");
    assert.equal((await body.locator('[data-edit-trace="delete"] del').allTextContents()).join(""), "戊庚");
    await page.waitForFunction(() => document.querySelector(".transport-time > span")?.title.includes("00:12.000"));
    const output = page.getByLabel("定位成片", { exact: true });
    const viewport = page.locator(".track-viewport");
    const time = () => page.locator(".transport-time strong").getAttribute("title");
    const scale = () => viewport.evaluate(el => el.scrollWidth / el.clientWidth);
    async function gesture(kind, from, to) {
      const box = await viewport.boundingBox();
      const row = await (kind === "seek" ? page.locator(".track-ruler") : output).boundingBox();
      const points = xs => xs.map((x, id) => ({ id, x: box.x + x * box.width, y: row.y + row.height / 2 }));
      const send = (type, xs) => touch.send("Input.dispatchTouchEvent", { type, touchPoints: points(xs) });
      await send("touchStart", from);
      await send("touchMove", to);
      await send(kind === "cancel" ? "touchCancel" : "touchEnd", []);
      await page.waitForTimeout(100);
    }
    async function browse() {
      const before = await time();
      await gesture("pinch", [.35, .65], [.16, .84]);
      assert(await scale() > 1.7);
      const left = await viewport.evaluate(el => el.scrollLeft);
      assert(left > 0);
      await gesture("pan", [.7], [.45]);
      assert(await viewport.evaluate(el => el.scrollLeft) > left + 10);
      await gesture("pinch", [.13, .87], [.45, .55]);
      assert.equal(await scale(), 1);
      await gesture("cancel", [.2], [.6]);
      assert.equal(await time(), before);
      assert.equal(await page.locator(".wave-selection").count(), 0);
    }
    assert.equal(await page.locator(".wave-point-buttons").count(), 0);
    const initialTime = await time();
    await gesture("pinch", [.35, .65], [.16, .84]);
    assert.equal(await scale(), 1);
    assert.equal(await time(), initialTime);
    await gesture("cancel", [.2], [.6]);
    assert.equal(await time(), initialTime);
    await gesture("drag", [.1], [.8]);
    assert.match(await time(), /^00:09\./);
    assert.equal(await page.locator(".wave-selection").count(), 0);
    await page.locator(".track-lane.active").tap();
    await page.waitForFunction(() => /00:0[67]\./.test(document.querySelector(".transport-time strong").title));
    await page.getByRole("button", { name: "展开波形" }).tap();
    await page.waitForFunction(() => document.querySelector(".track-board.is-expanded"));
    await page.waitForFunction(() => document.querySelector("#timeline-audio").clientWidth > innerWidth * .7);
    await page.waitForFunction(() => document.querySelector("#editor-timeline").clientHeight >= 155);
    await page.waitForFunction(() => document.querySelectorAll(".track-lane").length === 7, null, { timeout: 1600 });
    await page.waitForFunction(() => document.querySelector(".editor-timeline-scroll").clientHeight >= 212, null, { timeout: 1600 });
    const firstLane = await output.boundingBox();
    const panel = await page.locator(".editor-timeline-scroll").boundingBox();
    assert(firstLane.y + 44 * 4 <= panel.y + panel.height + 1, JSON.stringify({ firstLane, panel }));
    async function scrollTracks() {
      const scroller = page.locator(".editor-timeline-scroll");
      const area = await scroller.boundingBox();
      const ruler = page.locator(".track-ruler");
      const top = (await ruler.boundingBox()).y;
      const before = await time();
      async function swipe(up) {
        const x = area.x + area.width * .6;
        const a = area.y + 50;
        const b = area.y + area.height - 6;
        await press({ x, y: up ? b : a }, "touchStart");
        await press({ x: x + 3, y: up ? a : b }, "touchMove");
        await press(null, "touchEnd");
        await page.waitForTimeout(65);
      }
      for (let i = 0; i < 8; i++) {
        const lane = await page.locator(".track-lane").last().boundingBox();
        if (lane.y + lane.height <= area.y + area.height + 1) break;
        await swipe(true);
      }
      const last = await page.locator(".track-lane").last().boundingBox();
      const label = await page.locator(".track-head").last().boundingBox();
      assert(last.y + last.height <= area.y + area.height + 1 && last.y >= top + 35);
      assert(Math.abs(label.y - last.y) < 1);
      assert(Math.abs((await ruler.boundingBox()).y - top) < 1);
      assert(await page.locator(".track-lane").last().evaluate(el => {
        const rect = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.x + 20, rect.y + 20));
      }));
      for (let i = 0; i < 8 && await scroller.evaluate(el => el.scrollTop > 0); i++) await swipe(false);
      assert(Math.abs((await output.boundingBox()).y - top - 36) < 1);
      assert.equal(await time(), before);
    }
    await scrollTracks();
    await page.getByLabel("放大时间线", { exact: true }).tap();
    await page.getByLabel("缩小时间线", { exact: true }).tap();
    await page.setViewportSize({ width: 812, height: 375 });
    await page.waitForFunction(() => document.querySelector("#editor-timeline").clientHeight <= innerHeight / 2);
    assert(await page.getByRole("button", { name: "折叠波形" }).isVisible());
    await page.waitForTimeout(200);
    await scrollTracks();
    await page.setViewportSize({ width: 375, height: 720 });
    await page.waitForFunction(() => document.querySelector("#editor-timeline").clientHeight >= 155);
    await browse();
    const prior = await time();
    const originalMarker = await marker.textContent();
    await scrollExtent(true);
    await pane.evaluate(el => el.scrollTop = 320);
    const readingTop = await pane.evaluate(el => el.scrollTop);
    assert(readingTop > 200);
    const rulerBox = await page.locator(".track-ruler").boundingBox();
    const seekPoint = fraction => ({ x: rulerBox.x + rulerBox.width * fraction, y: rulerBox.y + 12 });
    await press(seekPoint(.28), "touchStart");
    await press(seekPoint(.07), "touchMove");
    await page.waitForFunction(() => document.querySelector(".transport-time strong")?.textContent.startsWith("00:00."), null, { timeout: 1500 });
    await page.waitForFunction(() => document.querySelector("[data-playhead]")?.textContent === "甲" &&
      document.querySelector(".editor-manuscript").scrollTop < 100, null, { timeout: 1500 });
    await press(null, "touchCancel");
    await page.waitForFunction(old => document.querySelector(".transport-time strong")?.title === old, prior);
    await page.waitForFunction(top => document.querySelector(".editor-manuscript").scrollTop === top, readingTop, { timeout: 1500 });
    assert.equal(await marker.textContent(), originalMarker);
    await scrollExtent(false);
    await page.locator(".track-lane.active").tap({ position: { x: 20, y: 14 } });
    assert.equal(await time(), prior);
    await gesture("seek", [.12], [.24]);
    assert.notEqual(await time(), prior);
    await page.waitForFunction(() => document.querySelector("[data-playhead]")?.textContent === "乙丙丁", null, { timeout: 1500 });
    await page.getByLabel("设选区起点", { exact: true }).tap();
    await gesture("seek", [.38], [.62]);
    await page.getByLabel("设选区终点", { exact: true }).tap();
    const boundaries = await page.locator(".wave-selection").first().getAttribute("style");
    const located = await time();
    await gesture("pinch", [.3, .7], [.1, .9]);
    await gesture("pan", [.75], [.35]);
    assert.equal(await time(), located);
    assert.equal(await page.locator(".wave-selection").first().getAttribute("style"), boundaries);
    await gesture("pinch", [.1, .9], [.45, .55]);
    await page.getByRole("button", { name: "试听选段" }).tap();
    await page.getByLabel("暂停播放", { exact: true }).tap();
    assert(await page.locator(".wave-selection").count() > 0);
    await page.getByRole("button", { name: "取消选段" }).tap();
    assert.equal(await page.locator(".wave-selection").count(), 0);
    await browse();
    await gesture("seek", [.12], [.24]);
    await page.getByLabel("设选区起点", { exact: true }).tap();
    await gesture("seek", [.38], [.62]);
    await page.getByLabel("设选区终点", { exact: true }).tap();
    await page.getByRole("button", { name: "试听选段" }).waitFor();
    await holdAt(await cue.boundingBox());
    await checkDock(".selection-dock");
    await page.getByLabel("取消文字选区").tap();
    await page.getByRole("button", { name: "折叠波形" }).waitFor();
    assert.equal(await page.locator(".wave-selection").count(), 0);
    await page.getByLabel("放大时间线", { exact: true }).tap();
    await page.getByRole("button", { name: "折叠波形" }).tap();
    await miniBar();
    assert.equal(await scale(), 1);
    await gesture("drag", [.2], [.5]);
    await page.getByRole("button", { name: "展开波形" }).tap();
    assert(await scale() > 1);
    assert(await viewport.evaluate(el => Math.abs(el.scrollLeft - (el.scrollWidth - el.clientWidth) / 2) < 4));
    await page.getByRole("button", { name: "折叠波形" }).tap();
    await page.context().setOffline(true);
    await page.getByText("连接中断，正在重连…").waitFor();
    await page.context().setOffline(false);
    await page.getByText("连接中断，正在重连…").waitFor({ state: "detached" });
    await page.getByLabel("返回首页").tap();
    await page.locator("input[type=file]").first().setInputFiles(join(folder,"test.wav"));
    const options = page.getByRole("dialog", { name: "导入录音" });
    assert.equal(await options.locator('[role="switch"][aria-checked="true"]').count(), 7);
    await options.getByRole("switch", { name: "语音转写" }).tap();
    assert.equal(await options.locator('[role="switch"][aria-checked="true"]').count(), 0);
    await options.getByRole("switch", { name: "缩短停顿" }).tap();
    assert.equal(await options.locator('[role="switch"][aria-checked="true"]').count(), 3);
    await options.getByRole("switch", { name: "语音转写" }).tap();
    await options.getByRole("button", { name: "上传并创建" }).tap();
    await page.getByLabel("返回首页").tap();
    await page.waitForFunction(() => document.querySelectorAll(".project-name").length === 2);
    assert.deepEqual(errors, []);
    assert(notices > 0);
    console.log("桌面及触摸播放头联动、取消恢复、迷你播放条、选区避让、双指缩放、平移、时间尺定位、I/O 选段与横竖屏、断线恢复、WebSocket、抽屉与宽屏切换、点播音频信号、七轨纵向浏览、波形定位及选段试听、长按暂停与拖选、字缝长按、滚动保留、取消后重抓、跨行往返、逐字微调、选区冲突、删除、撤销、删痕拖选和局部恢复、上传与切换通过");
  } finally {
    await browser.close();
  }
}

async function lanTest(url, fingerprint) {
  const { connect } = await import("node:tls");
  const address = new URL(url);
  assert.equal(address.protocol, "https:");
  const socket = connect({ host: address.hostname, port: +address.port, rejectUnauthorized: false });
  try {
    await once(socket, "secureConnect", { signal: AbortSignal.timeout(6000) });
    const cert = socket.getPeerCertificate();
    assert.equal(cert.fingerprint256.replaceAll(":", "").toLowerCase(), fingerprint);
    socket.write("POST /pair HTTP/1.1\r\nHost: " + address.host + "\r\nx-hatecut: " +
      address.hash.slice(1) + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    const [response] = await once(socket, "data", { signal: AbortSignal.timeout(6000) });
    assert.match(response.toString(), /^HTTP\/1.1 200/);
    console.log("局域网 HTTPS 指纹和配对通过");
  } finally {
    socket.destroy();
  }
}

async function smoke() {
  try {
    const input = join(folder, process.env.HATECUT_BROWSER_DRIVER ? "test.mkv" : "test.wav");
    const subtitle = join(folder, "test.srt");
    if (process.env.HATECUT_BROWSER_DRIVER) execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=2", join(folder, "test.wav")]);
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", longForm ? "sine=duration=1800:sample_rate=8000" : "sine=duration=14",
      ...(longForm ? ["-c:a", "flac"] : process.env.HATECUT_BROWSER_DRIVER ? [...Array(6).fill(["-map", "0:a"]).flat(), "-c:a", "pcm_s16le"] : []), input]);
    const suffix = process.env.HATECUT_BROWSER_DRIVER ? "丙丁\n\n3\n00:00:06,000 --> 00:00:07,000\n戊\n\n4\n00:00:07,000 --> 00:00:08,000\n己\n\n5\n00:00:08,000 --> 00:00:09,000\n庚" : "";
    writeFileSync(subtitle, "1\n00:00:00,000 --> 00:00:02,000\n甲\n\n2\n00:00:03,000 --> 00:00:05,000\n乙" + suffix + "\n");
    if (longForm) {
      const stamp = seconds => new Date(seconds * 1000).toISOString().slice(11, 19) + ",000";
      writeFileSync(subtitle, Array.from({ length: 900 }, (_, i) =>
        `${i + 1}\n${stamp(i * 2)} --> ${stamp(i * 2 + 2)}\n第${i}句用于核对长文定位。重复长文定位比较滚动条。`).join("\n\n") + "\n");
    }
    const items = join(folder, "items.json");
    writeFileSync(items, JSON.stringify([{ input, subtitle }]));
    run("project", "create");
    run("project", "ingest", "--apply", "--no-speech", "--input", items);
    const lan = process.env.HATECUT_TEST_LAN === "1";
    const projects = join(folder, "projects.json");
    const extra = join(folder, "other.podedit");
    execFileSync(cli, ["--project", extra, "project", "create"], { timeout: 20000 });
    writeFileSync(projects, JSON.stringify([extra, project, extra]));
    const library = lan || process.env.HATECUT_BROWSER_DRIVER ? [] : ["--input", projects];
    const env = { ...process.env };
    const recoveryConfig = env.HATECUT_TEST_SPEECH && env.HATECUT_TEST_RECOVERY === "1"
      ? readFileSync(env.PODCAST_SPEECH_CONFIG, "utf8") : undefined;
    if (recoveryConfig) {
      const broken = JSON.parse(recoveryConfig);
      broken.transcribe.program = join(folder, "missing-worker");
      env.PODCAST_SPEECH_CONFIG = join(folder, "recovery.json");
      writeFileSync(env.PODCAST_SPEECH_CONFIG, JSON.stringify(broken));
    }
    server = spawn(cli, [...args, "remote", "serve", "--mode", lan ? "lan" : "local", ...library], { timeout: 150000, env });
    const lines = createInterface({ input: server.stdout });
    const [line] = await Promise.race([once(lines, "line"), once(server, "exit").then(() => { throw Error("服务提前退出"); })]);
    assert.equal(JSON.parse(line).ok, true, JSON.parse(line).error?.message);
    const { url, fingerprint } = JSON.parse(line).result;
    if (lan) return await lanTest(url, fingerprint);
    const { origin, hash } = new URL(url);
    if (process.env.HATECUT_BROWSER_DRIVER) return await proxyFor(url);
    const send = (path, secret, body, projectId = "") => fetch(origin + "/" + path, {
      headers: { "x-hatecut": secret, "x-project": projectId, "x-client": "first", "content-type": "application/json" },
      method: body ? "POST" : "GET", body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });
    assert.equal((await send("document", "invalid")).status, 401);
    const pair = () => send("pair", hash.slice(1), {});
    const key = await (await pair()).text();
    assert.equal(key.length, 64);
    assert.equal((await pair()).status, 401);
    const entries = await (await send("projects", key)).json();
    assert.deepEqual(entries.map(p => p.name), ["test", "other"]);
    assert(!JSON.stringify(entries).includes(folder));
    const [root, other] = entries;
    rmSync(extra);
    assert.equal((await send("document", key, undefined, other.id)).status, 410);
    assert.deepEqual((await (await send("projects", key)).json()).map(p => p.id), [root.id]);
    assert(root.id);
    assert.equal((await send("document", key, undefined, "unknown")).status, 403);
    const assets = await (await send("read", key, { op: "assets", known: -1 }, root.id)).json();
    assert(!JSON.stringify(assets).includes(folder));
    const target = { assetId: assets.assets[0].id, stream: 0 };
    const clip = { ...target, startUs: 0, endUs: 1000000, review: false };
    assert.equal((await send("source", key, { ...clip, endUs: 21000000 })).status, 400);
    assert.equal(Buffer.from(await (await send("source", key, clip)).arrayBuffer()).toString("ascii", 0, 4), "RIFF");
    assert.equal((await send("speech", key, { op: "models" })).status, 400);
    assert.equal((await send("speech", key, { op: "cues" })).status, 200);
    const wave = await send("read", key, { op: "wave_info", assetId: target.assetId });
    assert.equal(wave.status, 200);
    assert.equal(typeof (await wave.json()).revision, "number");
    const peaks = await (await send("read", key, { op: "waveform", assetId: assets.assets[0].id, stream: 0 }, root.id)).json();
    assert(peaks.length > 0);
    const socket = new WebSocket(origin.replace("http:", "ws:") + "/events");
    const event = () => once(socket, "message", { signal: AbortSignal.timeout(4000) }).then(([msg]) => JSON.parse(msg.data).change);
    await once(socket, "open");
    const initial = event();
    socket.send(JSON.stringify({ session: key, path: root.id }));
    assert.equal(await initial, assets.change);
    const read = async () => (await send("document", key)).json();
    const doc = await read();
    assert.equal(doc.words.map(w => w.text).join(""), "甲乙");
    assert(!JSON.stringify(doc).includes(folder));
    console.log("配对、拒绝重放、文字稿读取通过");
    const audio = await send("preview", key, { revision: doc.revision, start: 0, end: 1000000 });
    assert.equal(audio.status, 200);
    assert.equal(Buffer.from(await audio.arrayBuffer()).subarray(0, 4).toString(), "RIFF");
    const compressed = await send("preview", key, { revision: doc.revision, start: 0, end: 1000000, compressed: true });
    assert.equal(compressed.status, 200);
    assert.equal(compressed.headers.get("content-type"), "audio/ogg");
    assert.equal(Buffer.from(await compressed.arrayBuffer()).subarray(0, 4).toString(), "OggS");
    assert.equal((await send("preview", key, { revision: doc.revision, start: 0, end: 30000000 })).status, 400);
    const edit = async (revision, action) => send("edit", key, { revision, operationId: crypto.randomUUID(), ...action });
    const del = { op: "delete", selection: [{ ...doc.words[0], from: 0, to: 1 }] };
    const take = () => fetch(origin + "/lease", { method: "POST", headers: { "x-hatecut": key, "x-client": "second", "content-type": "application/json" }, body: JSON.stringify("take") });
    assert.equal(await (await take()).text(), "mine");
    assert.equal((await edit(doc.revision, del)).status, 423);
    assert.equal(await (await send("lease", key, "take")).text(), "mine");
    const next = event();
    const operationId = crypto.randomUUID();
    const receipt = await (await edit(doc.revision, { ...del, operationId })).json();
    assert.equal(await next, receipt.change);
    socket.close();
    assert.equal(await (await take()).text(), "mine");
    assert.deepEqual(await (await edit(doc.revision, { ...del, operationId })).json(), receipt);
    assert.equal((await edit(receipt.revision, { op: "undo" })).status, 423);
    assert.equal((await send("speech", key, { op: "pause", ...target })).status, 423);
    assert.equal((await send("speech", key, { op: "align", ...target })).status, 423);
    assert.equal((await send("snapshots", key, { op: "list" })).status, 200);
    for (const action of [{op:"create",name:"blocked"}, {op:"restore",id:1,revision:receipt.revision},
      {op:"rename",id:1,name:"blocked"}, {op:"delete",id:1}]) {
      assert.equal((await send("snapshots", key, action)).status, 423);
    }
    assert.equal(await (await send("lease", key, "take")).text(), "mine");
    assert.notEqual((await edit(doc.revision, { op: "undo", operationId })).status, 200);
    assert.deepEqual(await (await edit(doc.revision, { ...del, operationId })).json(), receipt);
    assert.deepEqual(await (await send("read", key, { op: "timeline_operation", id: operationId })).json(), receipt);
    assert.equal((await edit(doc.revision, del)).status, 409);
    const stale = await edit(doc.revision, { op: "undo" });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "VERSION_CONFLICT");
    const cut = await read();
    const trace = cut.editTraces.find(t => t.kind === "delete");
    const deleted = await send("deleted", key, { revision: cut.revision, input: { deleteId: trace.deleteId, range: { start: 0, end: trace.audioFrames } } });
    assert.equal(deleted.status, 200);
    assert.equal(Buffer.from(await deleted.arrayBuffer()).subarray(0, 4).toString(), "RIFF");
    assert.equal(cut.words.map(w => w.text).join(""), "乙");
    assert.equal((await edit(cut.revision, { op: "undo" })).status, 200);
    const undone = await read();
    assert.equal(undone.words.length, 2);
    assert.equal((await edit(undone.revision, { op: "redo" })).status, 200);
    const redone = await read();
    assert.equal((await edit(redone.revision, { op: "command", command: { op: "restore_delete", deleteId: redone.editTraces.find(t => t.kind === "delete").deleteId } })).status, 200);
    assert.equal((await read()).words.length, 2);
    console.log("试听、精确删除、拒绝旧版本、撤销、重做、恢复通过");
    assert.equal((await send("speech", key, { op: "pause", ...target })).status, 200);
    assert.equal((await send("speech", key, { op: "resume", ...target })).status, 200);
    assert.equal((await send("speech", key, { op: "retry_failed", ...target })).status, 200);
    const ticket = await (await send("download", key, (await read()).revision)).text();
    assert.match(ticket, /^[a-f0-9]{64}$/);
    const urlForDownload = origin + "/download/" + ticket;
    assert.equal((await fetch(urlForDownload + "0")).status, 404);
    const downloaded = await fetch(urlForDownload);
    assert.equal(downloaded.status, 200);
    assert.equal(Buffer.from(await downloaded.arrayBuffer()).toString("ascii", 0, 4), "RIFF");
    assert.equal((await fetch(urlForDownload)).status, 404);
    const exported = await send("export", key, (await read()).revision);
    assert.equal(exported.status, 200);
    assert.equal(Buffer.from(await exported.arrayBuffer()).subarray(0, 4).toString(), "RIFF");
    const upload = body => fetch(origin + "/upload", { method: "POST", headers: { "x-hatecut": key }, body });
    const uploads = () => readdirSync(folder).filter(name => name.startsWith("HateCut-upload-"));
    assert.equal((await upload("not audio")).status, 415);
    assert.deepEqual(uploads(), []);
    const child = await verifyUpload(origin, key, readFileSync(process.env.HATECUT_TEST_SPEECH || input), send);
    assert(child.id && child.id !== root.id);
    assert.equal(uploads().length, 1, "失败、断开与并发重试不应残留临时目录");
    const scoped = (route, body) => send(route, key, body, child.id);
    assert.equal((await scoped("document")).status, 200);
    assert.equal((await scoped("progress")).status, 200);
    if (process.env.HATECUT_TEST_SPEECH) {
      const deadline = Date.now() + 90000;
      let controlled = false, retried = false;
      for (;;) {
        const progress = await (await scoped("progress")).json();
        if (!controlled && progress.jobs.length) {
          const { assetId, stream } = progress.jobs[0];
          const control = op => scoped("speech", { op, assetId, stream });
          const paused = await (await control("pause")).json();
          assert(paused.some(job => job.assetId === assetId && job.stream === stream && job.paused));
          const resumed = await (await control("resume")).json();
          assert(resumed.some(job => job.assetId === assetId && job.stream === stream && !job.paused));
          controlled = true;
          continue;
        }
        if (progress.state !== "running") {
          assert(controlled);
          assert.equal(progress.state, "done");
          if (recoveryConfig && !retried) {
            const failed = progress.jobs.find(job => job.transcription.failed);
            assert(failed, JSON.stringify(progress));
            assert(!JSON.stringify(progress).includes(folder));
            writeFileSync(env.PODCAST_SPEECH_CONFIG, recoveryConfig);
            const retry = await scoped("speech", { op: "retry_failed", assetId: failed.assetId, stream: failed.stream });
            assert.equal(retry.status, 200);
            retried = true;
            console.log("模拟语音程序缺失，恢复配置后在同一工程重试");
            continue;
          }
          assert(progress.jobs.every(job => !job.failed), JSON.stringify(progress));
          break;
        }
        assert(Date.now() < deadline, "语音任务超时");
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      const transcribed = await (await scoped("document")).json();
      assert(transcribed.words.some(word => word.text.trim()));
      const word = transcribed.words.find(w => /[\p{L}\p{N}]/u.test(w.text) && w.endFrame > w.startFrame);
      assert(word);
      const remove = await scoped("edit", { operationId: crypto.randomUUID(),
        op: "delete", revision: transcribed.revision, selection: [{ ...word, from: 0, to: word.text.length }],
      });
      assert.equal(remove.status, 200);
      const after = await (await scoped("document")).json();
      assert(after.timeline.sampleCount < transcribed.timeline.sampleCount);
      const id = after.editTraces.find(t => t.kind === "delete").deleteId;
      assert.equal((await scoped("edit", { operationId: crypto.randomUUID(), op: "command", revision: after.revision, command: { op: "restore_delete", deleteId: id } })).status, 200);
      const restored = await (await scoped("document")).json();
      assert.equal(restored.timeline.sampleCount, transcribed.timeline.sampleCount);
      console.log("真实语音队列、删除、恢复后音频长度通过，文字单元数", transcribed.words.length);
    }
    assert.equal((await read()).words.length, 2);
    assert.equal((await upload(readFileSync(input))).status, 200);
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
if (process.env.HATECUT_BROWSER_DRIVER && !longForm) {
  execFileSync(process.execPath, process.argv.slice(1), {
    env: { ...process.env, HATECUT_TEST_LONG: "1" }, stdio: "inherit", timeout: 90000,
  });
}
