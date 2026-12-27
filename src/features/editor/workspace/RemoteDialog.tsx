import { useEffect, useRef, useState } from "react";
import { Smartphone } from "lucide-react";
import { remoteAddresses, remoteStatus, startRemote, stopRemote, type RemoteLink } from "../../../platform/nativeRemote";
import "./RemoteDialog.css";

export function RemoteDialog({ path, onChange }: { path: string; onChange(): Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [link, setLink] = useState<RemoteLink | null>(null);
  const [message, setMessage] = useState("");
  const [addresses, setAddresses] = useState<string[]>([]);
  const [address, setAddress] = useState("");
  const [tunnel, setTunnel] = useState("");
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
        const next = await startRemote(path, lan, tunnel.trim(), lan && address ? address : undefined);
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
      onClick={() => {
        dialog.current?.showModal();
        void remoteAddresses().then(options => {
          setAddresses(options);
          setAddress(old => options.includes(old) ? old : options[0] ?? "");
        }).catch(() => setMessage("无法读取本机地址"));
      }}><Smartphone size={16} />{link && "●"}</button>
    <dialog ref={dialog} className="remote-dialog" aria-label="网页访问">
      <h2>{title}</h2>
      {!link ? <>
        <p>授权一个浏览器试听、修改、导出当前工程，并可在工程旁上传一份新录音（最多 512 MiB）。只在可信设备上打开链接。</p>
        {addresses.length > 0 && <select aria-label="局域网地址" value={address} onChange={event => setAddress(event.target.value)}>
          {addresses.map(ip => <option key={ip}>{ip}</option>)}
        </select>}
        <button disabled={busy} onClick={() => toggle(true)}>局域网扫码</button>
        <p>外网访问需先将自己的 HTTPS 隧道指向 http://127.0.0.1:8765，开启隧道身份验证。留空仅在本机使用。</p>
        <input type="url" aria-label="隧道地址" placeholder="https://edit.example.com" value={tunnel}
          onChange={event => setTunnel(event.target.value)} />
        <button disabled={busy} onClick={() => toggle(false)}>{tunnel.trim() ? "生成外网二维码" : "仅本机访问"}</button>
      </> : <>
        {link.paired ? <p>设备已配对 · 最长 12 小时</p> : <>
          <p>一次性链接，5 分钟内使用。过期请停止后重新开启。</p>
          {link.url.startsWith("https://") ? <>
            <img width="208" alt="网页访问二维码" src={"data:image/svg+xml;base64," + btoa(link.qr)} />
            {link.fingerprint && <><p>临时证书，请核对 SHA-256 指纹后再连接</p><code>{link.fingerprint}</code></>}
          </> : <p>复制链接到本机浏览器打开。</p>}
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
