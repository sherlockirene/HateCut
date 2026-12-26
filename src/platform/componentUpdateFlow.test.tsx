import { act, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ComponentManager from "../features/components/ComponentManager";
import UpdateDialog from "../features/updates/UpdateDialog";
import { mountPanelFixture } from "./nativePanelFixture";

const fixture = vi.hoisted(() => ({
  invoke: vi.fn(), choose: vi.fn(), overlay: undefined as { open: boolean; onOpenChange(value: boolean): void } | undefined,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: fixture.invoke, Channel: class { onmessage?: (value: number) => void; },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: fixture.choose }));
vi.mock("@radix-ui/react-alert-dialog", () => ({
  Root: (props: { open: boolean; onOpenChange(value: boolean): void; children: ReactNode }) => {
    fixture.overlay = props;
    return props.open ? props.children : null;
  },
  Portal: ({ children }: { children: ReactNode }) => children,
  Overlay: () => null,
  Content: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  Title: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  Description: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  Cancel: ({ children }: { children: ReactNode }) => <button onClick={() => fixture.overlay?.onOpenChange(false)}>{children}</button>,
}));

let panel: ReturnType<typeof mountPanelFixture>;
const requests = () => fixture.invoke.mock.calls;
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { resolve, reject, promise };
}
const press = (text: string) => act(async () => panel.click(text));
beforeEach(() => {
  fixture.invoke.mockReset();
  fixture.choose.mockReset();
  fixture.overlay = undefined;
  panel = mountPanelFixture();
});
afterEach(async () => { await panel.unmount(); vi.unstubAllGlobals(); });

it("组件目录取消不探测；切换失败回读旧后端，不发出已切换通知", async () => {
  const installed = { models: [{ id: "runtime", installed: true, version: "1", bytes: 10 }], source: "", override: false };
  const profile = { id: "automatic-profile", name: "合成原生", version: "1", worker: "CPU", managed: true, punctuation: true };
  fixture.invoke.mockImplementation(async (command, { op }) => {
    expect(command).toBe("component_action");
    if (op === "select") throw new Error("测试后端不可用");
    if (op === "profiles") return { profiles: [profile], current: profile.id, python: { available: true } };
    return installed;
  });
  await panel.render(<ComponentManager />);
  const changed = vi.fn();
  window.addEventListener("podcast-components-changed", changed);
  await press("模型与组件");
  expect(requests().map(([, args]) => args)).toEqual([
    { op: "list", id: "", input: null }, { op: "profiles", id: "", input: null }, { op: "catalog", id: "", input: null },
  ]);
  fixture.choose.mockResolvedValueOnce(null);
  await press("选择目录");
  expect(requests()).toHaveLength(3);
  fixture.choose.mockResolvedValueOnce("/synthetic/verified-catalog");
  await press("选择目录");
  expect(fixture.choose).toHaveBeenCalledWith({ directory: true, multiple: false, title: "选择已签名的组件目录" });
  expect(requests().slice(-1)[0][1]).toEqual({ op: "catalog", id: "", input: "/synthetic/verified-catalog" });
  const select = panel.query(node => node.tagName === "SELECT");
  await act(async () => { select.value = "python"; panel.dispatch(select, "change"); });
  expect(requests().slice(-2).map(([, args]) => args)).toEqual([
    { op: "select", id: "python", input: null }, { op: "profiles", id: "", input: null },
  ]);
  expect(panel.element.allText).toContain("测试后端不可用");
  expect(panel.element.allText).not.toContain("已切换");
  expect(changed).not.toHaveBeenCalled();
});

it("已安装组件先确认；签名检查失败不显示更新成功或惊动处理队列", async () => {
  const plan = { version: "2", download: 12, bytes: 12, required: 12, urls: ["/synthetic/v2"] };
  const ready = vi.fn();
  fixture.invoke.mockImplementation(async (command, { op, id }) => {
    expect(command).toBe("component_action");
    if (op === "update") {
      expect(id).toBe("runtime");
      throw { code: "COMPONENT_SIGNATURE", message: "测试签名失败" };
    }
    return { models: [{ id: "runtime", installed: true, version: "1", bytes: 10, available: plan }], source: "/synthetic/verified-catalog", override: false };
  });
  await panel.render(<ComponentManager onReady={ready} />);
  await press("安装语音组件");
  const changed = vi.fn();
  window.addEventListener("podcast-components-changed", changed);
  await press("更新");
  expect(requests().some(([, args]) => args.op === "update")).toBe(false);
  await press("更新");
  expect(requests().slice(-1)[0][1]).toEqual({ op: "update", id: "runtime", input: "/synthetic/verified-catalog" });
  expect(panel.element.allText).toContain("测试签名失败");
  expect(panel.element.allText).toContain("已安装 · 1");
  expect(changed).not.toHaveBeenCalled();
  expect(ready).not.toHaveBeenCalled();
});

it.each([true, false])("有 ONNX 的升级用户只在安装校验成功后启用 Core ML（通过：%s）", async verified => {
  const download = deferred<void>();
  const catalog = { version: "1", download: 12, bytes: 12, required: 12, urls: ["https://example.invalid/signed"] };
  const slot = "sensevoice-coreml", coreml = "apple-coreml";
  let installed = false, chosen = "onnx-cpu";
  const view = () => ({
    source: "https://example.invalid/components", override: false,
    asrModel: chosen === coreml ? slot : "sensevoice",
    models: ["runtime", "sensevoice", "align", "vad", "punctuate", slot].map(id => ({
      id, installed: id !== slot || installed, version: "1", bytes: 12, available: catalog,
    })),
  });
  const profile = () => ({
    current: chosen === coreml ? coreml : null, asrSelection: chosen, asrReady: true, coremlSupported: true,
    profiles: installed ? [{ id: coreml, name: "Core ML", version: "1", worker: "fixture", managed: false }] : [],
  });
  fixture.invoke.mockImplementation(async (command, { op, id, input }) => {
    expect(command).toBe("component_action");
    if (op === "install") {
      expect({ id, input }).toEqual({ id: slot, input: null });
      await download.promise;
      installed = true;
    }
    if (op === "activate") {
      expect(installed).toBe(true);
      expect(id).toBe(coreml);
      chosen = id;
    }
    return op === "profiles" || op === "activate" ? profile() : view();
  });
  const mutations = () => requests().map(([, args]) => args.op).filter(op => ["install", "activate", "setup", "remove"].includes(op));
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  await press("安装并启用");
  await press("取消");
  expect(mutations()).toEqual([]);
  await press("安装并启用");
  await press("安装并启用");
  expect(mutations()).toEqual(["install"]);
  expect(chosen).toBe("onnx-cpu");
  await act(async () => verified ? download.resolve() : download.reject(new Error("签名验证失败")));
  expect(mutations()).toEqual(verified ? ["install", "activate"] : ["install"]);
  expect(chosen).toBe(verified ? coreml : "onnx-cpu");
  expect(panel.element.allText).toContain(verified ? "已启用，后续转写使用新后端" : "签名验证失败");
});

it("更新校验失败可重试，下载跨首页重挂载，验证成功才允许安装指定版本", async () => {
  const info = { current: "0.1.0", version: "0.1.1", available: true, changes: ["虚构更新"], automatic: false };
  const first = deferred<void>(), second = deferred<void>();
  let downloads = 0;
  fixture.invoke.mockImplementation(async (command) => {
    if (command === "update_check") return info;
    if (command === "update_download") return ++downloads === 1 ? first.promise : second.promise;
    if (command === "update_install") throw new Error("合成安装错误");
    throw new Error("unexpected " + command);
  });
  await panel.render(<UpdateDialog disabled={false} />);
  await press("检查更新");
  expect(panel.element.allText).toContain("发现新版本");
  await press("下载更新");
  const progress = () => requests().filter(([name]) => name === "update_download").slice(-1)[0][1].progress;
  await act(async () => progress().onmessage(36));
  expect(panel.element.allText).toContain("36%");
  expect(requests().some(([cmd]) => cmd === "update_install")).toBe(false);
  await act(async () => { first.reject(new Error("测试签名验证失败")); });
  expect(panel.element.allText).toContain("测试签名验证失败");
  await press("重试");
  await press("下载更新");
  await panel.render(null);
  await act(async () => progress().onmessage(71));
  await panel.render(<UpdateDialog disabled={false} />);
  await press("查看下载进度 71%");
  expect(panel.element.allText).toContain("71%");
  await act(async () => second.resolve());
  expect(panel.element.allText).toContain("签名验证通过");
  await press("安装并重新启动");
  expect(requests().slice(-1)[0]).toEqual(["update_install", { version: info.version }]);
  expect(panel.element.allText).toContain("合成安装错误");
  expect(requests().filter(([name]) => name === "update_download").map(([, args]) => args.version)).toEqual([info.version, info.version]);
});

it("复用正式模型只显示只读状态，不允许安装、修复、移除或设置下载源", async () => {
  const catalog = { models: ["runtime", "sensevoice", "align", "vad", "punctuate"].map(id => ({
    id, installed: true, borrowed: true, version: "0.1.0", bytes: 100,
  })), source: "", override: false, asrModel: "sensevoice", devReuse: { ready: true } };
  fixture.invoke.mockImplementation(async (command, { op }) => {
    expect(command).toBe("component_action");
    if (op === "profiles") return { profiles: [], asrReady: true, asrSelection: "onnx-cpu" };
    if (op === "list" || op === "catalog") return catalog;
    throw new Error("复用面板不应发起 " + op);
  });
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  expect(panel.element.allText).toContain("已复用正式版模型 · 只读");
  expect(panel.element.allText).not.toContain("暂未提供");
  expect(panel.element.allText).not.toContain("未配置组件下载源");
  expect(panel.element.allText).not.toContain("选择目录");
  await press("重新检查");
  expect(requests().map(([, args]) => args.op)).toEqual(["list", "profiles", "catalog", "profiles"]);
});

it("平台不支持组件时只解释原因，再次打开可恢复安装入口", async () => {
  const unavailable = { id: "runtime", installed: false, bytes: 0, error: { code: "COMPONENT_PLATFORM", message: "此平台暂无组件包" } };
  fixture.invoke.mockResolvedValueOnce({ models: [unavailable], source: "", override: false });
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  expect(requests().map(([, args]) => args.op)).toEqual(["list"]);
  expect(panel.element.allText).toContain("此平台暂无组件包");
  expect(panel.element.allText).not.toMatch(/一键安装|选择目录|FFmpeg 已内置/);
  await press("完成");
  fixture.invoke.mockResolvedValue({ models: [], source: "", override: false, profiles: [] });
  await press("模型与组件");
  expect(panel.element.allText).toContain("选择目录");
});

it("Windows 只在点击后下载，失败可重试，安装后恢复语音任务", async () => {
  const ready = vi.fn();
  const local = { models: [], windowsSpeech: { installed: false, download: 312392029 }, override: false };
  fixture.invoke.mockResolvedValueOnce(local).mockRejectedValueOnce({ message: "下载失败" })
    .mockResolvedValueOnce({ ...local, windowsSpeech: { installed: true, download: 312392029 } });
  await panel.render(<ComponentManager onReady={ready} />);
  await press("安装语音组件");
  expect(requests().map(([, args]) => args.op)).toEqual(["list"]);
  await press("下载并安装");
  expect(panel.element.allText).toContain("下载失败");
  expect(ready).not.toHaveBeenCalled();
  await press("下载并安装");
  expect(requests().map(([, args]) => args.op)).toEqual(["list", "setup", "setup"]);
  expect(ready).toHaveBeenCalledOnce();
});

it("Windows 不覆盖外部语音配置，移除需确认", async () => {
  const state = { models: [], windowsSpeech: { installed: true, download: 1 }, override: true };
  fixture.invoke.mockResolvedValueOnce(state).mockResolvedValueOnce({ ...state, windowsSpeech: { installed: false } });
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  expect(panel.element.allText).toContain("自定义配置");
  await press("移除模型");
  expect(requests()).toHaveLength(1);
  await press("确认移除");
  expect(requests()[1][1]).toMatchObject({ op: "remove", id: "speech" });
  expect(panel.element.allText).not.toContain("下载并安装");
});

it("Windows 后台下载跨页面显示进度，重新打开不会重复安装", async () => {
  vi.useFakeTimers();
  try {
    const task = deferred<unknown>();
    const local = { models: ["sensevoice", "align"].map(id => ({ id, installed: false, bytes: 0 })), windowsSpeech: { installed: false, download: 100 }, override: false };
    fixture.invoke.mockResolvedValueOnce(local).mockReturnValueOnce(task.promise)
      .mockResolvedValue({ ...local, windowsSpeech: { ...local.windowsSpeech, progress: { received: 37, total: 100 } } });
    await panel.render(<ComponentManager />);
    await press("模型与组件");
    await press("下载并安装");
    await press("后台继续");
    await panel.render(null);
    await panel.render(<ComponentManager />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    const visible = panel.element.allText;
    await press("查看下载进度 37%");
    await act(async () => task.resolve({ ...local, windowsSpeech: { installed: true, download: 100 } }));
    expect(visible).toContain("查看下载进度 37%");
    expect(visible).toContain("模型与工具");
    expect(visible).toContain("暂停全部");
    expect(visible).toContain("字级对齐");
    expect(visible).not.toContain("Apple 芯片");
    expect(panel.element.allText).toContain("已安装");
    expect(requests().filter(([, args]) => args.op === "setup")).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

it("Windows 在新页面暂停后仍可继续原下载", async () => {
  const task = deferred<unknown>();
  const local = { models: [], windowsSpeech: { installed: false, download: 100, progress: { received: 20, total: 100 } } };
  fixture.invoke.mockResolvedValueOnce(local).mockReturnValueOnce(task.promise)
    .mockResolvedValueOnce(local).mockResolvedValueOnce({ ...local, windowsSpeech: { installed: true, download: 100 } });
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  await press("下载并安装");
  await panel.render(null);
  await panel.render(<ComponentManager />);
  await press("查看下载进度 20%");
  await press("暂停全部");
  expect(requests()[2][1]).toMatchObject({ op: "pause", id: "setup" });
  await act(async () => task.reject({ code: "COMPONENT_PAUSED" }));
  expect(panel.element.allText).toContain("已暂停");
  await press("继续");
  expect(panel.element.allText).toContain("语音模型已安装");
});

it("Windows 复用单项安装和移除确认，不触发整包操作", async () => {
  let installed = false;
  fixture.invoke.mockImplementation(async (_, { op }) => {
    if (op === "install") installed = true;
    if (op === "remove") installed = false;
    return { override: false, windowsSpeech: { installed: true, download: 0 },
      models: [{ id: "vad", installed, bytes: 10, version: "1",
        actions: installed ? ["repair", "remove"] : ["install"], dependencies: ["speech"],
        available: { version: "1", urls: [], bytes: 10, download: 10, required: 20 } }] };
  });
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  await press("安装语音检测");
  expect(requests()[requests().length - 1][1]).toMatchObject({ op: "install", id: "vad" });
  await press("移除语音检测");
  expect(requests()[requests().length - 1][1]).toMatchObject({ op: "list" });
  await press("确认移除");
  expect(requests()[requests().length - 1][1]).toMatchObject({ op: "remove", id: "vad" });
});

it("Windows 跨页面暂停智能标点后继续单项下载", async () => {
  const task = deferred<unknown>();
  const local = { override: false, models: [{ id: "punctuate", bytes: 0, installed: false,
    actions: ["install"], available: { urls: [], version: "1", download: 10, bytes: 10, required: 20 } }],
    windowsSpeech: { installed: true, download: 10, progress: { received: 3, total: 10 } } };
  fixture.invoke.mockResolvedValueOnce(local).mockReturnValueOnce(task.promise)
    .mockResolvedValueOnce(local).mockResolvedValueOnce(local);
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  await press("安装智能标点");
  await panel.render(null);
  await panel.render(<ComponentManager />);
  await press("查看下载进度 30%");
  await press("暂停全部");
  await act(async () => task.reject({ code: "COMPONENT_PAUSED" }));
  await press("继续");
  expect(requests().map(([, args]) => [args.op, args.id])).toEqual([
    ["list", ""], ["install", "punctuate"], ["pause", "setup"], ["install", "punctuate"],
  ]);
});

it("Windows 单独移除转写不确认整包，离线目录传给同一后台任务", async () => {
  const dir = "D:\\本地 模型";
  const local = { override: false, windowsSpeech: { installed: true, download: 1 },
    models: [{ id: "sensevoice", installed: true, bytes: 1, version: "1", actions: ["repair", "remove"],
      available: { version: "1", urls: [], bytes: 1, download: 1, required: 1 } }] };
  fixture.invoke.mockResolvedValue(local);
  fixture.choose.mockResolvedValue(dir);
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  await press("移除模型");
  expect(panel.element.allText).not.toContain("仅移除");
  await press("取消");
  await press("选择目录");
  expect(panel.element.allText).toContain("离线目录 · " + dir);
  await press("校验并修复");
  expect(requests()[requests().length - 1][1]).toMatchObject({ id: "speech", op: "repair", input: dir });
  await press("恢复默认");
});

it("Windows 推理设备可切换，分别显示识别与对齐的上次执行情况", async () => {
  const windowsSpeech = { installed: true, download: 1, inference: { device: "auto", transcribe: "CPU 回退", align: "DirectML · Radeon" } };
  const local = { models: [], windowsSpeech, override: false };
  fixture.invoke.mockResolvedValueOnce(local).mockResolvedValueOnce({ ...local,
    windowsSpeech: { ...windowsSpeech, inference: { ...windowsSpeech.inference, device: "onnx-cpu" } } });
  await panel.render(<ComponentManager />);
  await press("模型与组件");
  expect(panel.element.allText).toContain("CPU 回退");
  expect(panel.element.allText).toContain("DirectML · Radeon");
  const select = panel.query(node => node.tagName === "SELECT");
  await act(async () => { select.value = "onnx-cpu"; panel.dispatch(select, "change"); });
  expect(requests()[requests().length - 1][1]).toEqual({ op: "select", id: "onnx-cpu", input: null });
});
