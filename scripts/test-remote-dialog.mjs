// Render production CSS and the real sharing component with isolated Tauri responses.
// HATECUT_BROWSER_DRIVER points to the same Playwright installation as test-remote.mjs.
import assert from "node:assert/strict";
import { build } from "vite";
import { resolve } from "node:path";

const { chromium } = await import(process.env.HATECUT_BROWSER_DRIVER);
const entry = resolve("sharing-fixture.tsx");
const bundle = await build({
  logLevel: "error",
  build: { write: false, rollupOptions: { input: entry } },
  plugins: [{
    name: "sharing-fixture",
    resolveId: id => id === entry ? id : null,
    load: id => id === entry ? `
      import { createRoot } from "react-dom/client";
      import "./src/shared/theme/theme.css";
      import "./src/features/editor/App.css";
      import "./src/features/projects/ProjectHome.css";
      import { RemoteDialog } from "./src/features/editor/workspace/RemoteDialog";
      createRoot(document.querySelector("main")).render(<div className="project-toolbar">
        <div className="project-toolbar-group project-toolbar-tools">
          <RemoteDialog path="" onChange={async () => {}} />
          <button id="neighbor">外观</button>
        </div>
      </div>);
    ` : null,
  }],
});
const files = bundle.output;
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 840, height: 740 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("https://fixture.invalid/", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><main></main>' }));
    await page.goto("https://fixture.invalid/");
    await page.evaluate(mode => {
      document.documentElement.className = mode;
      localStorage.setItem("podcast-source-projects", JSON.stringify(Array.from({ length: 9 }, (_, i) => ({
        id: "source-project:/节目" + i + ".podedit", name: "节目" + i,
      }))));
      window.isTauri = true;
      window.calls = [];
      window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
        window.calls.push(cmd);
        if (cmd === "remote_addresses") return ["192.168.1.14"];
        if (cmd === "remote_device") {
          window.link.invitation = args.op === "invite" ? 299 : 0;
          if (args.op === "revoke") window.link.devices = window.link.devices.filter(d => d.id !== args.id);
        }
        if (cmd === "remote_stop") window.link = null;
        if (cmd === "remote_start") window.link = {
          ...args, qr: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="white"/></svg>',
          paired: false, remaining: 300, imported: [], fingerprint: args.quick ? "" : "ab".repeat(32),
          url: args.quick ? "https://stub.trycloudflare.com/#test" : "https://192.168.1.14:3456/#test",
        };
        return structuredClone(window.link || null);
      } };
    }, theme);
    for (const file of files.filter(f => f.fileName.endsWith(".css"))) await page.addStyleTag({ content: file.source });
    await page.addScriptTag({ type: "module", content: files.find(f => f.isEntry).code });
    const trigger = page.getByRole("button", { name: "网页访问", exact: true });
    const dialog = page.locator("dialog");
    const click = name => dialog.getByRole("button", { name, exact: true }).click();
    await trigger.waitFor();
    let neighbor = await page.locator("#neighbor").boundingBox();
    async function check(state) {
      await page.locator('[data-sharing="' + state + '"]').waitFor();
      assert.deepEqual(await page.locator("#neighbor").boundingBox(), neighbor);
      assert(await dialog.evaluate(el => el.clientWidth >= el.scrollWidth && el.getBoundingClientRect().bottom <= innerHeight));
      assert.equal(await page.locator(".remote-trigger svg").evaluate(el => getComputedStyle(el).animationName), "none");
    }
    await trigger.click();
    await check("idle");
    if (process.env.HATECUT_UI_PREVIEW) await dialog.screenshot({ path: process.env.HATECUT_UI_PREVIEW + theme + ".png" });
    await click("外网");
    await dialog.getByText("开启外网访问").waitFor();
    assert(await dialog.evaluate(el => el.clientWidth >= el.scrollWidth));
    await click("自定义隧道");
    await dialog.getByLabel("隧道地址").fill("http://invalid/path");
    assert(await dialog.getByText("生成二维码").isDisabled());
    await click("局域网");
    await dialog.getByLabel("搜索项目").fill("节目2");
    await click("全选搜索结果");
    await click("生成二维码");
    await check("waiting");
    assert.deepEqual(await page.evaluate(() => window.link.projects), ["/节目2.podedit"]);
    await click("复制链接");
    await dialog.getByText("已复制").waitFor();
    await page.keyboard.press("Escape");
    await trigger.click();
    await check("waiting");
    await page.evaluate(() => Object.assign(window.link, { paired: true, online: true, remaining: 42000 }));
    await check("online");
    if (process.env.HATECUT_UI_PREVIEW) await dialog.screenshot({ path: process.env.HATECUT_UI_PREVIEW + theme + "-paired.png" });
    assert.equal(await dialog.locator("img").count(), 0);
    await page.evaluate(() => { window.link.online = false; });
    await check("paired");
    await click("更换设备");
    await check("waiting");
    assert.deepEqual(await page.evaluate(() => window.calls.filter(c => ["remote_stop", "remote_start"].includes(c))),
      ["remote_start", "remote_stop", "remote_start"]);
    await page.setViewportSize({ width: 350, height: 470 });
    neighbor = await page.locator("#neighbor").boundingBox();
    await dialog.locator("summary").last().click();
    assert(await dialog.evaluate(el => el.clientWidth >= el.scrollWidth && el.getBoundingClientRect().bottom <= innerHeight));
    await click("停止共享");
    await click("外网");
    await click("临时链接");
    await click("开启外网访问");
    await check("waiting");
    assert.equal(await page.evaluate(() => window.link.quick), true);
    assert.equal(await dialog.locator("img").count(), 1);
    await page.evaluate(() => { window.link.reconnecting = true; });
    await dialog.getByText(/正在重连/).waitFor();
    assert.equal(await dialog.locator("img").count(), 0);
    await page.evaluate(() => { window.link.reconnecting = false; });
    await dialog.locator("img").waitFor();
    await page.evaluate(() => Object.assign(window.link, { paired: true, online: true, devices: [
      { name: "iPhone · Safari", id: "a", online: true, editing: true, connected: 64, last: 0 },
      { name: "Windows · Chrome", id: "b", online: false, editing: false, connected: 360, last: 55 },
    ] }));
    await check("online");
    await click("添加设备");
    await dialog.locator("img").waitFor();
    assert(await dialog.evaluate(el => el.clientWidth >= el.scrollWidth));
    await click("取消邀请");
    await click("断开 iPhone · Safari");
    await click("确认断开");
    assert.deepEqual(await page.evaluate(() => window.link.devices.map(d => d.id)), ["b"]);
    await click("停止共享");
    assert.deepEqual(errors, []);
    console.log(theme, "共享配置、搜索、扫码、换设备、断开、关闭恢复、窄窗及入口位置通过");
    await page.close();
  }
} finally { await browser.close(); }
