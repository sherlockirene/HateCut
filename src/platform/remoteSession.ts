// Only the embedded HTTP host sets this attribute. Vite previews keep their local workspace.
export const remote = typeof document !== "undefined" && document.documentElement?.hasAttribute("data-remote") === true;
const client = remote ? crypto.randomUUID() : "";
const storage = "hatecut.remote.session";
let session = "";
let pairing: Promise<void> | undefined;

export function pairRemote() {
  return pairing ??= (async () => {
    session = sessionStorage.getItem(storage) ?? "";
    if (location.hash) {
      const pin = location.hash.slice(1);
      const response = await fetch("/pair", { method: "POST", headers: { "x-hatecut": pin }, signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw Error("链接已使用或过期，请重新扫码。");
      session = await response.text();
      sessionStorage.setItem(storage, session);
      history.replaceState(null, "", "/");
    }
    if (!session) throw Error("请通过桌面端二维码访问。");
  })().catch(error => { pairing = undefined; throw error; });
}

export async function request(path: string, route: string, data?: unknown, signal = AbortSignal.timeout(25000)) {
  const file = data instanceof File;
  const response = await fetch("/" + route, {
    signal, method: data === undefined ? "GET" : "POST",
    headers: { "x-hatecut": session, "x-project": path, "x-client": client,
      ...(file ? { "x-filename": encodeURIComponent(data.name.replace(/\.[^.]+$/, "")) } : {}), "content-type": file ? "application/octet-stream" : "application/json" },
    body: file ? data : JSON.stringify(data),
  });
  if (response.status === 401 || response.status === 410) {
    window.dispatchEvent(new Event("remote-expired"));
    throw Error("共享已停止或工程已移动，请重新配对。");
  }
  if (response.status === 409) throw Object.assign(Error("工程已更新，请核对最新内容后重试。"), { code: "PROJECT_CHANGED" });
  if (response.status === 422) throw Object.assign(Error("选区缺少准确音频边界，请重新选择。"), { code: "ALIGNMENT_REQUIRED" });
  if (response.status === 423) throw Object.assign(Error("该项目正在另一设备编辑，请先接管。"), { code: "EDIT_BUSY" });
  if (!response.ok) throw Error("桌面请求失败（" + response.status + "）");
  return response;
}

export async function json<T>(path: string, route: string, data?: unknown): Promise<T> {
  return (await request(path, route, data)).json();
}

export function subscribe(path: string, refresh: () => void) {
  let closed = false;
  let socket: WebSocket;
  let retry: number;
  let lastMessage = 0;
  function start() {
    if (closed) return;
    socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/events");
    socket.onopen = () => socket.send(JSON.stringify({ session, path }));
    socket.onmessage = () => { if (!closed) { lastMessage = Date.now(); refresh(); } };
    socket.onclose = () => {
      lastMessage = 0;
      if (!closed) retry = window.setTimeout(start, 4000);
    };
  }
  start();
  const fallback = window.setInterval(() => { if (!document.hidden && Date.now() - lastMessage > 16000) refresh(); }, 5000);
  window.addEventListener("online", refresh);
  return () => {
    closed = true;
    socket.close();
    clearTimeout(retry);
    clearInterval(fallback);
    window.removeEventListener("online", refresh);
  };
}
