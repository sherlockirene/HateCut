import { readRecentProjects, rememberRecentSource, sourcePrefix } from "../../projects/recent/recentProjects";
import type { ProjectEntry } from "../../../platform/projects";
import { useEffect, useRef, useState } from "react";
import { EditLease } from "./EditLease";
import { MonitorSmartphone } from "lucide-react";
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
  const [options, setOptions] = useState<ProjectEntry[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    let mounted = true;
    void remoteStatus().then(value => { if (mounted) setLink(value); }).catch(() => {});
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    if (!link) return;
    let mounted = true;
    async function check() {
      const next = await remoteStatus();
      if (!mounted) return;
      let reload = Boolean(next?.changed);
      for (const file of next?.imported ?? []) {
        if (!readRecentProjects().some(entry => entry.id === sourcePrefix + file)) {
          rememberRecentSource(file, file.split(/[\\/]/).pop() ?? "录音");
          reload = true;
        }
      }
      if (reload) await refresh.current();
      if (!next || next.paired !== link?.paired || next.imported?.length !== link?.imported?.length) setLink(next);
    }
    const timer = setInterval(() => void check().catch(() => setMessage("同步失败，请重新打开项目")), 2000);
    return () => { mounted = false; clearInterval(timer); };
  }, [link]);
  async function toggle(lan: boolean) {
    setBusy(true);
    setMessage("");
    try {
      if (link) {
        await stopRemote();

        setLink(null);
      } else {

        const next = await startRemote(path, lan, tunnel.trim(), lan && address ? address : undefined, selected);
        setLink(next);
      }
    } catch (error) {
      setMessage((error as Error)?.message ?? "服务不可用，请检查网络和端口");
    } finally {
      setBusy(false);
    }
  }
  const state = message ? "error" : link?.paired ? "paired" : link ? "waiting" : "idle";
  const title = { idle: "网页访问", waiting: "等待设备配对", paired: "设备已配对", error: "网页访问异常" }[state];
  return <>
    {path && link?.paired && <EditLease path={path} />}
    <button type="button" title={title} aria-label="网页访问" aria-description={title} aria-haspopup="dialog" data-sharing={state} className="editor-icon remote-trigger"
      onClick={() => {
        dialog.current?.showModal();
        setOptions(readRecentProjects().filter(item => item.id !== sourcePrefix + path));
        setSelected([]);
        void remoteAddresses().then(options => {
          setAddresses(options);
          setAddress(old => options.includes(old) ? old : options[0] ?? "");
        }).catch(() => setMessage("无法读取本机地址"));
      }}><MonitorSmartphone size={17} aria-hidden /></button>
    <dialog ref={dialog} className="remote-dialog" aria-label="网页访问">
      <h2>{title}</h2>
      {!link ? <>
        <p>授权浏览器编辑、导出{path ? "当前项目和勾选项目" : "勾选项目"}，并可上传新录音（每份最多 512 MiB）。切换项目后共享继续。仅限可信设备。
        </p>
        {options.length > 0 && <fieldset><legend>共享项目</legend>{options.map(item => {
          const file = item.id.slice(sourcePrefix.length);
          return <label key={item.id}><input type="checkbox" checked={selected.includes(file)}
            onChange={event => setSelected(event.target.checked ? [...selected, file] : selected.filter(p => p !== file))} />{item.name}</label>;
        })}</fieldset>}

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
        {link.imported?.map(file => <p key={file}>新录音已保存到 <code>{file}</code></p>)}
        <button disabled={busy} onClick={() => toggle(false)}>停止共享</button>
      </>}
      {message && <p role="alert">{message}</p>}
      <button onClick={() => dialog.current?.close()}>关闭窗口</button>
    </dialog>
  </>;
}
