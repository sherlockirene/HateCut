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
  const link = { url: "https://192.168.1.10:1234/#test", fingerprint: "abc", qr: "<svg/>", paired: false };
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
    await act(async () => panel.click("局域网扫码"));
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
