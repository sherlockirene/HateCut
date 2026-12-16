import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ComponentManager from "../features/components/ComponentManager";
import type { ComponentCatalog, ComponentId } from "./nativeComponents";
import { mountPanelFixture } from "./nativePanelFixture";

const call = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: call, isTauri: () => true }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const terms = "funasr-model-license-1.1-reference";
const source = "https://github.com/example/studio/releases/download/dependencies";
const modelIds = ["runtime", "sensevoice", "align", "vad", "punctuate"] as const;
const plan = { version: "1.0", download: 12, bytes: 24, required: 36, urls: [source + "/pinned-fixture"] };
function document(accepted = false, available = false, installed: readonly ComponentId[] = [], dismissed = false): ComponentCatalog {
  return {
    models: [...modelIds, "media" as const].map(id => ({ id, installed: installed.includes(id),
      version: installed.includes(id) ? plan.version : undefined, bytes: installed.includes(id) ? 24 : 0,
      available: available && id !== "media" ? plan : undefined })),
    referenceConsent: { terms, accepted, configured: true, dismissed }, source: accepted ? source : "", override: false,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(next => { resolve = next; });
  return { promise, resolve };
}
let panel: ReturnType<typeof mountPanelFixture>;
const press = (label: string) => act(async () => panel.click(label));
const options = () => call.mock.calls.filter(([cmd]) => cmd === "component_action").map(([, args]) => args);
const operations = () => options().map(args => args.op);
const button = (label: string) => panel.query(node => node.tagName === "BUTTON" &&
  (node.allText === label || node.attributes.get("aria-label") === label));
const enabled = (label: string) => !button(label).attributes.has("disabled");
const agreement = () => panel.element.find(node => node.tagName === "DIALOG" &&
  node.attributes.get("aria-label") === "模型使用协议");
const modelsPanel = () => panel.query(node => node.tagName === "DIALOG" && node.attributes.get("aria-label") === "模型与组件");

beforeEach(() => {
  call.mockReset();
  panel = mountPanelFixture();
});
afterEach(async () => { await panel.unmount(); vi.unstubAllGlobals(); });

it("新参考用户进入首页只弹独立协议，协议来源默认折叠并打开精确链接", async () => {
  call.mockImplementation(async (command) => command === "component_action" ? document() : undefined);
  await panel.render(<ComponentManager welcomeReference />);
  expect(agreement()?.open).toBe(true);
  expect(modelsPanel().open).toBe(false);
  expect(operations()).toEqual(["list"]);
  expect(agreement()?.allText).toContain("仅供参考与学习");
  const details = panel.query(node => node.tagName === "DETAILS" && node.allText.includes("查看各模型协议与来源"));
  expect(details.attributes.has("open")).toBe(false);
  const link = panel.query(node => node.tagName === "A" && node.allText.includes("FunASR 模型协议 1.1"));
  expect(link.attributes.get("href")).toBe("https://github.com/modelscope/FunASR/blob/58830eca4012644aac0c3218c3ccc7d98f003fda/MODEL_LICENSE");
  await act(async () => panel.dispatch(link, "click"));
  expect(call.mock.calls.slice(-1)[0]).toEqual(["open_reference_model_link", { id: "funasr-terms" }]);
  expect(operations()).toEqual(["list"]);
});

it("同意只保存选择并打开模型面板；目录检查和下载等用户点击推荐安装", async () => {
  const accepted = deferred<ComponentCatalog>();
  const catalog = deferred<ComponentCatalog>();
  const setup = deferred<ComponentCatalog>();
  let agreed = false;
  let installed: readonly ComponentId[] = [];
  call.mockImplementation(async (_command, { op, id, input }) => {
    if (op === "profiles") return { profiles: [] };
    if (op === "accept-reference") {
      expect(id).toBe(terms);
      expect(input).toBeNull();
      const receipt = await accepted.promise;
      agreed = true;
      return receipt;
    }
    if (op === "catalog") return catalog.promise;
    if (op === "setup") {
      expect(input).toBe(source);
      const result = await setup.promise;
      installed = modelIds;
      return result;
    }
    return document(agreed, false, installed);
  });
  await panel.render(<ComponentManager welcomeReference />);
  await act(async () => { panel.click("同意并继续"); panel.click("同意并继续"); });
  expect(operations()).toEqual(["list", "accept-reference"]);
  await act(async () => accepted.resolve(document(true)));
  expect(agreement()).toBeUndefined();
  expect(modelsPanel().open).toBe(true);
  expect(modelsPanel().allText).not.toContain("协议");
  expect(enabled("安装推荐模型")).toBe(true);
  expect(operations()).toEqual(["list", "accept-reference"]);
  await press("安装推荐模型");
  expect(operations()).toEqual(["list", "accept-reference", "catalog"]);
  await act(async () => catalog.resolve(document(true, true)));
  expect(operations().slice(-1)).toEqual(["setup"]);
  await act(async () => setup.resolve(document(true, false, modelIds)));
  expect(modelsPanel().allText).toContain("所有模型已就绪");
  expect(agreement()).toBeUndefined();
});

it("暂不启用只记住暂缓；下次进首页不提醒，手动按安装可找回同一协议", async () => {
  let dismissed = false;
  call.mockImplementation(async (_cmd, { op, id, input }) => {
    if (op === "profiles") return { profiles: [] };
    if (op === "dismiss-reference") {
      expect(id).toBe(terms);
      expect(input).toBeNull();
      dismissed = true;
    }
    return document(false, false, [], dismissed);
  });
  await panel.render(<ComponentManager welcomeReference key="first" />);
  await press("暂不启用");
  expect(agreement()).toBeUndefined();
  expect(modelsPanel().open).toBe(false);
  expect(operations()).toEqual(["list", "dismiss-reference"]);
  await panel.render(<ComponentManager welcomeReference key="second" />);
  expect(agreement()).toBeUndefined();
  await press("模型与组件");
  await press("安装语音检测");
  expect(agreement()?.open).toBe(true);
  expect(operations()).toEqual(["list", "dismiss-reference", "list", "list", "profiles"]);
  expect(operations()).not.toContain("accept-reference");
  expect(operations()).not.toContain("catalog");
});

it("已同意的用户只在点击安装时检查来源，逐项只下载所选模型和所需运行库", async () => {
  const installed: ComponentId[] = [];
  const transfers: ComponentId[] = [];
  call.mockImplementation(async (_cmd, { op, id, input }) => {
    if (op === "profiles") return { profiles: [] };
    if (op === "install") {
      expect(input).toBe(source);
      transfers.push(id);
      installed.push(id);
    }
    return document(true, op === "catalog", installed, true);
  });
  await panel.render(<ComponentManager welcomeReference />);
  expect(agreement()).toBeUndefined();
  await press("模型与组件");
  expect(operations()).toEqual(["list", "list", "profiles"]);
  await press("安装语音检测");
  expect(agreement()).toBeUndefined();
  expect(transfers).toEqual(["runtime", "vad"]);
  await press("安装智能标点");
  expect(agreement()).toBeUndefined();
  expect(transfers).toEqual(["runtime", "vad", "punctuate"]);
  expect(operations()).not.toContain("accept-reference");
  expect(operations()).not.toContain("setup");
});

it("清单失败后重试仍使用原安装选择；下载中断保留已装内容，不再次要求同意", async () => {
  let probes = 0;
  let setups = 0;
  let installed: readonly ComponentId[] = [];
  call.mockImplementation(async (_command, { op }) => {
    if (op === "profiles") return { profiles: [] };
    if (op === "catalog") {
      if (++probes === 1) throw new Error("参考清单暂时连不上");
      return document(true, true, installed);
    }
    if (op === "setup") {
      if (++setups === 1) { installed = ["runtime"]; throw new Error("模型下载中断"); }
      installed = modelIds;
    }
    return document(true, false, installed);
  });
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  await press("安装推荐模型");
  expect(modelsPanel().allText).toContain("参考清单暂时连不上");
  expect(operations()).not.toContain("setup");
  await press("重试检查");
  expect(modelsPanel().allText).toContain("模型下载中断");
  expect(modelsPanel().allText).toContain("已安装 · 1.0");
  await press("重试安装");
  expect(agreement()).toBeUndefined();
  expect(operations().filter(op => op === "setup")).toHaveLength(2);
  expect(modelsPanel().allText).toContain("所有模型已就绪");
});

it("没有后端保存回执则保留协议，不打开下载面板或下载", async () => {
  call.mockImplementation(async () => document());
  await panel.render(<ComponentManager welcomeReference />);
  await press("同意并继续");
  expect(agreement()?.allText).toContain("未能保存参考用途确认");
  expect(enabled("同意并继续")).toBe(true);
  expect(modelsPanel().open).toBe(false);
  expect(operations()).toEqual(["list", "accept-reference"]);
});
