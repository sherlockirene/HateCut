import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteDialog } from "../features/editor/workspace/RemoteDialog";
import { mountPanelFixture } from "./nativePanelFixture";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  invoke.mockReset();
});

it("开启共享使用所选私网，关闭弹窗仍同步远程修改，离开工程保留应用级授权", async () => {
  vi.useFakeTimers();
  const panel = mountPanelFixture();
  const refresh = vi.fn().mockResolvedValue(undefined);
  const link = { url: "https://192.168.1.10:1234/#test", fingerprint: "abc", qr: "<svg/>", paired: false, remaining: 300, path: "/fixture.podedit", projects: [], imported: [] };
  invoke.mockImplementation(async (command) => {
    switch (command) {
      case "remote_addresses": return ["192.168.1.10"];
      case "remote_start": return link;
      case "remote_status": return !invoke.mock.calls.some(([name]) => name === "remote_start") ? null : { ...link, paired: true, changed: true };
      case "remote_stop": return;
      default: throw Error(command);
    }
  });
  try {
    await panel.render(<RemoteDialog path="/fixture.podedit" onChange={refresh} />);
    expect(invoke).toHaveBeenCalledWith("remote_status");
    await act(async () => panel.click("网页访问"));
    await act(async () => panel.click("生成二维码"));
    expect(invoke).toHaveBeenCalledWith("remote_start", {
      path: "/fixture.podedit", lan: true, tunnel: "", address: "192.168.1.10", projects: [],
    });
    expect(panel.element.allText).toContain("abc");
    await act(async () => panel.click("关闭窗口"));
    expect(invoke).not.toHaveBeenCalledWith("remote_stop");
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(refresh).toHaveBeenCalledOnce();
    expect(panel.element.allText).toContain("设备已配对");
  } finally {
    await panel.unmount();
  }
  expect(invoke).not.toHaveBeenCalledWith("remote_stop");
});

it("共享入口不追加文字，链接过期后沿用原授权范围换码，停止后恢复初始状态", async () => {
  vi.useFakeTimers();
  const panel = mountPanelFixture();
  let active = true;
  const link = { url: "https://192.168.1.10:1234/#test", fingerprint: "abc", qr: "<svg/>", paired: false,
    remaining: 1, path: "/original.podedit", projects: ["/second.podedit"], imported: [] };
  invoke.mockImplementation(async command => {
    if (command === "remote_addresses") return ["192.168.1.10"];
    if (command === "remote_status") return active ? link : null;
    if (command === "remote_stop") { active = false; return; }
    if (command === "remote_start") return { ...link, remaining: 300 };
  });
  try {
    await panel.render(<RemoteDialog path="" onChange={async () => {}} />);
    const trigger = () => panel.query(node => node.attributes.get("data-sharing") !== undefined);
    expect(trigger().allText).toBe("");
    expect(trigger().attributes.get("data-sharing")).toBe("waiting");
    await act(async () => panel.click("网页访问"));
    await act(async () => { active = false; await vi.advanceTimersByTimeAsync(2200); });
    expect(trigger().attributes.get("data-sharing")).toBe("expired");
    await act(async () => panel.click("重新生成"));
    expect(invoke).toHaveBeenCalledWith("remote_start", {
      path: "/original.podedit", projects: ["/second.podedit"], lan: true, address: "192.168.1.10", tunnel: "",
    });
    await act(async () => panel.click("停止共享"));
    expect(trigger().attributes.get("data-sharing")).toBe("idle");
  } finally { await panel.unmount(); }
});

it("换设备失败后不再显示旧授权，可重试外网共享且保留已上传项目", async () => {
  vi.useFakeTimers();
  const panel = mountPanelFixture();
  const link = { url: "https://edit.example.com/#test", fingerprint: "", qr: "<svg/>", paired: true,
    remaining: 120, path: "", projects: [], imported: ["/new.podedit"], online: true };
  vi.stubGlobal("localStorage", { getItem: () => "[]", setItem: vi.fn() });
  let fail = true;
  invoke.mockImplementation(async cmd => {
    if (cmd === "remote_addresses") return [];
    if (cmd === "remote_status") return link;
    if (cmd === "remote_start") {
      if (fail) throw new Error("端口暂时不可用");
      return { ...link, paired: false, online: false, remaining: 300 };
    }
  });
  try {
    await panel.render(<RemoteDialog path="" onChange={async () => {}} />);
    await act(async () => panel.click("网页访问"));
    await act(async () => panel.click("更换设备"));
    expect(panel.element.allText).toContain("端口暂时不可用");
    expect(panel.element.allText).not.toContain("设备已配对");
    fail = false;
    await act(async () => panel.click("重新生成"));
    expect(panel.element.allText).toContain("扫码开始剪辑");
    expect(invoke).toHaveBeenLastCalledWith("remote_start", {
      path: "", projects: ["/new.podedit"], lan: false, tunnel: "https://edit.example.com", address: undefined,
    });
  } finally { await panel.unmount(); }
});

it("临时外网换码不会复用旧域名，断线后可立即停止", async () => {
  vi.useFakeTimers();
  const panel = mountPanelFixture();
  const link = { url: "https://test.trycloudflare.com/#test", fingerprint: "", qr: "<svg/>", paired: false,
    remaining: 120, path: "", projects: [], imported: [], quick: true, reconnecting: false };
  let active = false;
  invoke.mockImplementation(async cmd => {
    if (cmd === "remote_addresses") return [];
    if (cmd === "remote_status") return active ? { ...link } : null;
    if (cmd === "remote_start") { active = true; return link; }
    if (cmd === "remote_stop") active = false;
  });
  try {
    await panel.render(<RemoteDialog path="" onChange={async () => {}} />);
    await act(async () => panel.click("网页访问"));
    await act(async () => panel.click("外网"));
    expect(panel.element.allText).toContain("Cloudflare");
    await act(async () => panel.click("开启外网访问"));
    await act(async () => panel.click("重新生成"));
    expect(invoke).toHaveBeenLastCalledWith("remote_start", {
      quick: true, path: "", projects: [], lan: false, address: undefined, tunnel: "",
    });
    link.reconnecting = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(panel.element.allText).toContain("正在重连");
    await act(async () => panel.click("停止共享"));
    expect(active).toBe(false);
  } finally { await panel.unmount(); }
});

it("取消外网连接后拒绝迟到的二维码", async () => {
  const panel = mountPanelFixture();
  let resolveStart!: (value: unknown) => void;
  const started = new Promise<unknown>(resolve => { resolveStart = resolve; });
  invoke.mockImplementation(async cmd => {
    if (cmd === "remote_addresses") return [];
    if (cmd === "remote_status") return null;
    if (cmd === "remote_start") return started;
  });
  try {
    await panel.render(<RemoteDialog path="" onChange={async () => {}} />);
    for (const label of ["网页访问", "外网", "开启外网访问", "取消连接"]) await act(async () => panel.click(label));
    expect(invoke).toHaveBeenCalledWith("remote_stop");
    await act(async () => resolveStart({ url: "https://stale.trycloudflare.com/#expired" }));
    expect(panel.element.allText).not.toContain("stale.trycloudflare.com");
    expect(panel.element.allText).toContain("开启外网访问");
  } finally { await panel.unmount(); }
});

it("外网下载展示真实进度，添加设备不重启服务", async () => {
  vi.useFakeTimers();
  const panel = mountPanelFixture();
  let finish!: (value: unknown) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  const link = { url: "https://example.com/#one", fingerprint: "", qr: "<svg/>", paired: true,
    remaining: 600, path: "", projects: [], imported: [], quick: true, devices: [
      { id: "id1", name: "iPhone · Safari", online: true, editing: true, connected: 10, last: 1 },
    ] };
  invoke.mockImplementation(async cmd => {
    if (cmd === "remote_addresses") return [];
    if (cmd === "remote_status") return null;
    if (cmd === "remote_start") return pending;
    if (cmd === "cloudflare_progress") return { phase: "download", received: 500, total: 1000, speed: 100 };
    if (cmd === "remote_device") return { ...link, invitation: 299, url: "https://example.com/#two" };
  });
  try {
    await panel.render(<RemoteDialog path="" onChange={async () => {}} />);
    for (const label of ["网页访问", "外网", "开启外网访问"]) await act(async () => panel.click(label));
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(panel.element.allText).toContain("50%");
    await act(async () => panel.click("后台继续"));
    await panel.render(<RemoteDialog key="editor" path="/new.podedit" onChange={async () => {}} />);
    await act(async () => panel.click("网页访问"));
    expect(panel.element.allText).toContain("50%");
    expect(invoke.mock.calls.filter(([name]) => name === "remote_start")).toHaveLength(1);
    await act(async () => finish(link));
    expect(panel.element.allText).toContain("iPhone · Safari");
    await act(async () => panel.click("添加设备"));
    expect(panel.element.allText).toContain("复制链接");
    expect(invoke).not.toHaveBeenCalledWith("remote_stop");
  } finally { await panel.unmount(); }
});
