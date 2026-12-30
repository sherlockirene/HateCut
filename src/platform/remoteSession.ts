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
      sessionStorage.removeItem("hatecut.remote.upload");
      sessionStorage.removeItem("hatecut.remote.project");
      sessionStorage.setItem(storage, session);
      history.replaceState(null, "", "/");
    }
    if (!session) throw Error("请通过桌面端二维码访问。");
  })().catch(error => { pairing = undefined; throw error; });
}

export function sessionHeaders(path: string) {
  return { "x-hatecut": session, "x-project": path, "x-client": client, "content-type": "application/json" };
}

export async function request(path: string, route: string, data?: unknown, signal = AbortSignal.timeout(route === "document" ? 45000 : 25000)) {
  const response = await fetch("/" + route, {
    signal, method: data === undefined ? "GET" : "POST",
    headers: sessionHeaders(path), body: JSON.stringify(data),
  });
  if (!response.ok) {
    const details = response.headers.get("content-type")?.includes("application/json")
      ? await response.json().catch(() => null) : null;
    throw Object.assign(remoteFailure(response.status, path, details), { status: response.status });
  }
  return response;
}

export async function json<T>(path: string, route: string, data?: unknown): Promise<T> {
  return (await request(path, route, data)).json();
}

let checking = false;
export function heartbeat() {
  if (checking || !session || navigator.onLine === false) return;
  checking = true;
  void request("", "heartbeat", undefined, AbortSignal.timeout(4500))
    .catch(() => {}).finally(() => { checking = false; });
}

export function onRemoteResume(refresh: () => void) {
  const visible = () => { if (!document.hidden) refresh(); };
  const restored = (e: PageTransitionEvent) => { if (e.persisted) visible(); };
  window.addEventListener("online", visible);
  window.addEventListener("pageshow", restored);
  document.addEventListener("visibilitychange", visible);
  return () => {
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("online", visible);
    window.removeEventListener("pageshow", restored);
  };
}

export function subscribe(path: string, refresh: () => void) {
  let closed = false;
  let socket: WebSocket | undefined;
  let retry: number;
  let lastMessage = 0;
  let connected = false;
  function start() {
    if (closed) return;
    clearTimeout(retry);
    const old = socket;
    socket = undefined;
    old?.close();
    connected = false;
    lastMessage = Date.now();
    try {
      const connection = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/events");
      socket = connection;
      connection.onopen = () => {
        if (socket === connection && !closed) connection.send(JSON.stringify({ session, path }));
      };
      connection.onmessage = () => {
        if (socket !== connection || closed) return;
        connected = true;
        lastMessage = Date.now();
        refresh();
      };
      connection.onclose = () => {
        if (socket !== connection || closed) return;
        socket = undefined;
        retry = window.setTimeout(start, 4000);
      };
    } catch { socket = undefined; }
  }
  function resume() {
    refresh();
    if (!socket || socket.readyState > 1 || Date.now() - lastMessage > 16000) start();
  }
  start();
  const fallback = window.setInterval(() => {
    if (document.hidden) return;
    if (!socket || !connected || Date.now() - lastMessage > 16000) refresh();
    if (Date.now() - lastMessage > 30000) start();
  }, 5000);
  const unsubscribe = onRemoteResume(resume);
  return () => {
    closed = true;
    socket?.close();
    clearTimeout(retry);
    clearInterval(fallback);
    unsubscribe();
  };
}

export function remoteFailure(status: number, path: string, details?: { code?: string; message?: string; currentRevision?: number }) {
  if (status === 401) {
    sessionStorage.removeItem(storage);
    session = "";
    pairing = undefined;
    window.dispatchEvent(new Event("remote-expired"));
    return Object.assign(Error("共享已停止，请重新扫码。"), { code: "REMOTE_EXPIRED" });
  }
  if (status === 410 || (status === 403 && path)) {
    window.dispatchEvent(new CustomEvent("remote-project-gone", { detail: path }));
    return Object.assign(Error("该项目已移走或不再共享。"), { code: "REMOTE_PROJECT_GONE" });
  }
  if (details?.code && details.message) {
    return Object.assign(Error(details.message), { code: details.code, currentRevision: details.currentRevision });
  }
  const messages: Record<number, string> = {
    408: "上传超时，请检查网络后重试。", 409: "工程已更新，请核对最新内容后重试。",
    413: "请选择 512 MiB 以内的音频。", 415: "无法读取音频，请选择 WAV、MP3、M4A 或 FLAC 文件。",
    422: "选区缺少准确音频边界，请重新选择。", 423: "该项目正在另一设备编辑，请先接管。",
    429: "桌面正在处理其他任务，请稍后重试。", 507: "无法保存文件，请检查桌面磁盘空间和写入权限。",
  };
  const codes: Record<number, string> = { 409: "PROJECT_CHANGED", 422: "ALIGNMENT_REQUIRED", 423: "EDIT_BUSY" };
  return Object.assign(Error(messages[status] ?? "桌面请求失败（" + status + "）"), { code: codes[status] ?? "REMOTE_HTTP" });
}
