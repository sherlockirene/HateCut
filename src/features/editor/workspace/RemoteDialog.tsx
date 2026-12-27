import { useEffect, useRef, useState } from "react";
import { Smartphone } from "lucide-react";
import { remoteStatus, startRemote, stopRemote, type RemoteLink } from "../../../platform/nativeRemote";
import "./RemoteDialog.css";

export function RemoteDialog({ path, onChange }: { path: string; onChange(): Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [link, setLink] = useState<RemoteLink | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useRef(onChange);
  refresh.current = onChange;
  const active = useRef(false);
  useEffect(() => () => {
    if (active.current) void stopRemote();
  }, []);
  useEffect(() => {
    if (!link) return;
    const timer = setInterval(() => {
      void remoteStatus().then(next => {
        if (next?.changed) void refresh.current().catch(() => setMessage("请重新打开项目同步文字"));
        if (next?.paired !== link.paired || next?.imported !== link.imported) setLink(old => old?.url === link.url ? next : old);
      }).catch(() => setMessage("读取共享状态失败"));
    }, 2000);
    return () => clearInterval(timer);
  }, [link]);
  async function toggle(lan: boolean) {
    setBusy(true);
    setMessage("");
    try {
      if (link) {
        await stopRemote();
        active.current = false;
        setLink(null);
      } else {
        active.current = true;
        const next = await startRemote(path, lan);
        if (!dialog.current) await stopRemote();
        else setLink(next);
      }
    } catch (error) {
      setMessage((error as Error)?.message ?? "服务不可用，请检查网络和端口");
    } finally {
      setBusy(false);
    }
  }
  const title = link ? "网页访问已开启" : "网页访问";
  return <>
    <button type="button" title={title} aria-label={title} className="editor-icon"
      onClick={() => dialog.current?.showModal()}><Smartphone size={16} />{link && "●"}</button>
    <dialog ref={dialog} className="remote-dialog" aria-label="网页访问">
      <h2>{title}</h2>
      {!link ? <>
        <p>授权一个浏览器试听、修改、导出当前工程，并可在工程旁上传一份新录音（最多 512 MiB）。只在可信设备上打开链接。</p>
        <button disabled={busy} onClick={() => toggle(true)}>局域网扫码</button>
        <button disabled={busy} onClick={() => toggle(false)}>本机 / 安全隧道</button>
      </> : <>
        {link.paired ? <p>设备已连接 · 最长 12 小时</p> : <>
          <p>一次性链接，5 分钟内使用。过期请停止后重新开启。</p>
          {link.fingerprint ? <>
            <img width="208" alt="网页访问二维码" src={"data:image/svg+xml;base64," + btoa(link.qr)} />
            <p>临时证书，请核对 SHA-256 指纹后再连接</p><code>{link.fingerprint}</code>
          </> : <p>外网请用已启用身份验证的 HTTPS 隧道指向本机 8765 端口，保留链接中 # 及后面的授权码。</p>}
          <input readOnly aria-label="一次性访问链接" value={link.url} onFocus={event => event.target.select()} />
        </>}
        {link.imported && <p>新录音已保存到 <code>{link.imported}</code></p>}
        <button disabled={busy} onClick={() => toggle(false)}>停止共享</button>
      </>}
      {message && <p role="alert">{message}</p>}
      <button onClick={() => dialog.current?.close()}>关闭窗口</button>
    </dialog>
  </>;
}
