import { afterEach, expect, it, vi } from "vitest";
import { request, subscribe } from "./remoteSession";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it.each([[422, "DELETE_RESTORE_ALIGNMENT_REQUIRED"], [503, "PROJECT_BUSY"], [409, "VERSION_CONFLICT"]])(
  "传递业务错误 %s %s", async (status, code) => {
    vi.stubGlobal("fetch", async () => Response.json({ code, message: "剪辑提示", currentRevision: 4 }, { status }));
    await expect(request("a", "edit", {})).rejects.toMatchObject({ code, message: "剪辑提示", currentRevision: 4 });
  });

it("单个工程移走不会清除其他共享项目", async () => {
  const win = new EventTarget();
  vi.stubGlobal("window", win);
  const expired = vi.fn();
  win.addEventListener("remote-expired", expired);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 410 }));
  await expect(request("a", "document")).rejects.toMatchObject({ code: "REMOTE_PROJECT_GONE" });
  expect(expired).not.toHaveBeenCalled();
});

it("前台恢复立即刷新并在卸载后停止", () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setInterval, setTimeout }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal("location", { protocol: "https:", host: "localhost" });
  vi.stubGlobal("WebSocket", class { close() {} });
  const refresh = vi.fn();
  const close = subscribe("a", refresh);
  document.dispatchEvent(new Event("visibilitychange"));
  close();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("撤销授权清除凭据，通知会话退出", async () => {
  const win = new EventTarget();
  const expired = vi.fn();
  const removeItem = vi.fn();
  vi.stubGlobal("window", win);
  vi.stubGlobal("sessionStorage", { removeItem });
  win.addEventListener("remote-expired", expired);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  await expect(request("a", "document")).rejects.toMatchObject({ code: "REMOTE_EXPIRED" });
  expect(expired).toHaveBeenCalledOnce();
  expect(removeItem).toHaveBeenCalledWith("hatecut.remote.session");
});

it("失去心跳后重建订阅，过期连接不再触发刷新，隐藏时不轮询", () => {
  vi.useFakeTimers();
  const sockets: { onmessage?: () => void; close(): void }[] = [];
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setInterval, setTimeout }));
  const doc = Object.assign(new EventTarget(), { hidden: true });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("location", { protocol: "https:", host: "localhost" });
  vi.stubGlobal("WebSocket", class {
    readyState = 1;
    close = vi.fn();
    constructor() { sockets.push(this); }
  });
  const refresh = vi.fn();
  const close = subscribe("a", refresh);
  vi.advanceTimersByTime(35000);
  expect(refresh).not.toHaveBeenCalled();
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  expect(sockets).toHaveLength(2);
  expect(sockets[0].close).toHaveBeenCalledOnce();
  sockets[0].onmessage?.();
  expect(refresh).toHaveBeenCalledOnce();
  sockets[1].onmessage?.();
  expect(refresh).toHaveBeenCalledTimes(2);
  close();
  vi.advanceTimersByTime(35000);
  expect(refresh).toHaveBeenCalledTimes(2);
});
