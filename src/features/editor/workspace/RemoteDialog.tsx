import { useEffect, useRef, useState } from "react";
import { Check, Copy, Globe, Laptop, MonitorSmartphone, RefreshCw, Wifi, X } from "lucide-react";
import { readRecentProjects, sourcePrefix } from "../../projects/recent/recentProjects";
import { projectName } from "../../projects/projectFiles";
import { writeClipboardText } from "../../../platform/nativeEditorHandoff";
import { remoteAddresses } from "../../../platform/nativeRemote";
import { NetworkProgress } from "../../components/NetworkProgress";
import { RemoteDevices } from "./RemoteDevices";
import { EditLease } from "./EditLease";
import { previousOptions, useRemoteSharing } from "./useRemoteSharing";
import "./RemoteDialog.css";

const titles = {
  idle: "网页访问", waiting: "等待设备配对", paired: "设备已配对", online: "项目实时连接中",
  expired: "共享已过期", error: "网页访问异常",
};

function Remaining({ seconds }: { seconds: number }) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    setLeft(seconds);
    const end = Date.now() + seconds * 1000;
    const timer = setInterval(() => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [seconds]);
  return <time>{new Date(left * 1000).toISOString().slice(left >= 3600 ? 11 : 14, 19)}</time>;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(""), 2200);
    return () => clearTimeout(timer);
  }, [result]);
  return <button onClick={async () => {
    try { await writeClipboardText(text); setResult("已复制"); }
    catch { setResult("复制失败"); }
  }}>{result === "已复制" ? <Check size={14} /> : <Copy size={14} />}{result || label}</button>;
}

type Props = { path: string; onChange(): Promise<void>; onOpen?(id: string): void };

export function RemoteDialog({ path, onChange, onOpen }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { link, change, manage, state, busy, connecting, error } = useRemoteSharing(onChange);
  const [addresses, setAddresses] = useState<string[]>([]);
  const [address, setAddress] = useState("");
  const [custom, setCustom] = useState(false);
  const [tunnel, setTunnel] = useState("");
  const [mode, setMode] = useState<"lan" | "tunnel" | "local">("lan");
  const [options, setOptions] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [networkError, setNetworkError] = useState(false);
  const visible = options.filter(file => projectName(file).toLowerCase().includes(query.trim().toLowerCase()));
  const all = visible.every(file => selected.includes(file));
  const count = selected.length + Number(Boolean(path));
  const previous = link && previousOptions(link);
  const shared = previous ? [previous.path, ...previous.projects].filter(Boolean) : [];
  const lan = mode === "lan";
  const local = mode === "local";
  const expired = link?.remaining === 0;
  const inviting = link && !expired && (!link.paired || Boolean(link.invitation));
  const online = !expired && link?.devices?.filter(d => d.online).length;
  const quick = mode === "tunnel" && !custom;
  const invalid = mode === "tunnel" && custom && !/^https:\/\/[^/?#@\s]+\/?$/i.test(tunnel.trim());
  function open() {
    dialog.current?.showModal();
    setQuery("");
    setOptions(readRecentProjects().map(item => item.id.slice(sourcePrefix.length)).filter(file => file !== path));
    setNetworkError(false);
    void remoteAddresses().then(list => {
      setAddresses(list);
      setAddress(old => list.includes(old) ? old : list[0] ?? "");
      setNetworkError(!list.length);
    }).catch(() => setNetworkError(true));
  }

  return <>
    {path && link?.paired && !expired && shared.includes(path) && <EditLease path={path} />}
    <button type="button" title={connecting ? "正在开启外网访问" : online ? online + " 台设备在线" : titles[state]} aria-label="网页访问" aria-description={titles[state]}
      aria-haspopup="dialog" data-sharing={connecting ? "waiting" : state} className="editor-icon remote-trigger" onClick={open}>
      <MonitorSmartphone size={17} aria-hidden />
      {online ? <span aria-hidden>{online > 9 ? "9+" : online}</span> : null}
    </button>
    <dialog ref={dialog} className="remote-dialog" aria-label="网页访问">
      <header><h2>网页访问</h2>
        <button aria-label="关闭窗口" onClick={() => dialog.current?.close()}><X size={17} /></button>
      </header>
      {connecting ? <section className="remote-hero" role="status">
        <RefreshCw size={28} aria-hidden />
        <h3>正在开启外网访问</h3>
        <NetworkProgress />
        <button className="remote-primary" onClick={() => dialog.current?.close()}>后台继续</button>
        <button className="remote-stop" onClick={() => change()}>取消连接</button>
      </section> : !link || !previous ? <>
        <p>在手机或另一台电脑上继续剪辑</p>
        <div className="remote-tabs" role="group" aria-label="访问方式">
          <button aria-pressed={lan} onClick={() => setMode("lan")}><Wifi size={15} />局域网</button>
          <button aria-pressed={mode === "tunnel"} onClick={() => setMode("tunnel")}><Globe size={15} />外网</button>
          <button aria-pressed={local} onClick={() => setMode("local")}><Laptop size={15} />本机</button>
        </div>
        <div className="remote-row"><strong>共享项目 · {count}</strong>
          {visible.length > 0 && <button className="remote-text" onClick={() => setSelected(all
            ? selected.filter(file => !visible.includes(file)) : [...new Set([...selected, ...visible])])}>
            {all ? "取消全选" : "全选"}{query.trim() && "搜索结果"}</button>}
        </div>
        {options.length > 5 && <input type="search" aria-label="搜索项目" placeholder="搜索项目" value={query}
          onChange={e => setQuery(e.target.value)} />}
        {(options.length > 0 || path) && <div className="remote-files">
          {path && <label title={path}><input type="checkbox" checked disabled /><span>{projectName(path)}</span>当前项目</label>}
          {visible.map(file => <label key={file} title={file}>
            <input type="checkbox" checked={selected.includes(file)} onChange={e => setSelected(e.target.checked
              ? [...selected, file] : selected.filter(p => p !== file))} /><span>{projectName(file)}</span>
          </label>)}
          {!visible.length && query && <p>未找到匹配的项目</p>}
        </div>}
        <p>{count ? "允许试听、编辑、导出及上传新录音。" : "未选项目，仅允许上传新录音并编辑新项目。"}{quick ? "上传大小还受 Cloudflare 限制" : "每份最多 512 MiB"}，仅分享给可信设备。</p>
        {lan ? <>
          {networkError && <p role="alert">未找到局域网地址，请检查网络后重新打开。</p>}
          <details><summary>高级设置</summary>
            <label>局域网地址<select value={address} onChange={e => setAddress(e.target.value)}>
              {addresses.map(ip => <option key={ip}>{ip}</option>)}
            </select></label>
          </details>
        </> : local ? <p>仅允许这台电脑的浏览器访问。</p> : <>
          <div className="remote-tabs" role="group" aria-label="外网连接方式">
            <button aria-pressed={!custom} onClick={() => setCustom(false)}>临时链接</button>
            <button aria-pressed={custom} onClick={() => setCustom(true)}>自定义隧道</button>
          </div>
          {quick ? <div className="remote-network">
            <strong>Cloudflare 临时隧道 · 试用</strong>
            <p>无需账号或域名。首次开启会下载官方组件，音频和文稿经 Cloudflare 转发。</p>
            <p>请保持电脑联网且不休眠。仅向可信设备分享，停止后链接失效。</p>
          </div> : <>
          <div className="remote-row"><code>http://127.0.0.1:8765</code>
            <CopyButton text="http://127.0.0.1:8765" label="复制地址" /></div>
          <p>将已启用身份验证的 HTTPS 隧道指向上方地址。</p>
          <input type="url" aria-label="隧道地址" placeholder="https://edit.example.com" value={tunnel}
            onChange={e => setTunnel(e.target.value)} />
          {invalid && tunnel && <p role="alert">请输入 HTTPS 根地址，不能带路径、账号或参数。</p>}
          </>}
        </>}
        <button className="remote-primary" disabled={busy || invalid || (lan && !address)} onClick={() => change({
          quick, path, projects: selected, lan, address: lan ? address : undefined, tunnel: mode === "tunnel" && custom ? tunnel.trim() : "",
        })}>{quick ? "开启外网访问" : local ? "生成本机链接" : "生成二维码"}</button>
      </> : <section key={link.url}>
        <div className="remote-hero">
          {expired || !inviting ? <MonitorSmartphone size={42} strokeWidth={1.4} /> : null}
          {link.quick && <p>Cloudflare 临时隧道</p>}
          <h3>{link.quick && expired ? "外网访问已结束" : link.reconnecting && !expired ? "外网连接中断，正在重连…" : expired ? link.paired ? "共享已结束" : "链接已过期" : !inviting ? link.devices?.length === 0 ? "等待添加设备" : "设备已配对"
            : previous.lan || previous.tunnel || previous.quick ? "扫码开始剪辑" : "在本机浏览器中打开"}</h3>
          {inviting && !link.reconnecting && <>
            {previous.lan && <p>请使用同一局域网内的设备扫码</p>}
            {link.url.startsWith("https://") && <img width="208" height="208" alt="网页访问二维码"
              src={"data:image/svg+xml;base64," + btoa(link.qr)} />}
          </>}
          {!expired && <p>{inviting ? "一次性链接" : link.devices ? "共享会话" : link.online ? "项目实时连接中" : "暂无项目实时连接"} · 剩余 <Remaining seconds={inviting && link.invitation ? link.invitation : link.remaining} /></p>}
          <div className="remote-actions">
            {inviting && !link.reconnecting && <CopyButton text={link.url} label="复制链接" />}
            {link.devices && link.paired && !expired ? <>
              {inviting && <button disabled={busy} onClick={() => manage("cancel")}>取消邀请</button>}
              <button disabled={busy || link.reconnecting} onClick={() => manage("invite")}>
                {inviting ? "重新生成" : "添加设备"}</button>
            </> : <button disabled={busy} onClick={() => change(previous)}>
              <RefreshCw size={14} />{link.paired && !expired ? "更换设备" : "重新生成"}</button>}
          </div>
        </div>
        {link.quick && !expired && <p>请保持电脑联网。长时间断开后需重新生成链接。</p>}
        {!expired && link.devices && link.devices.length > 0 &&
          <RemoteDevices devices={link.devices} busy={busy} revoke={id => manage("revoke", id)} />}
        {link.paired && !link.devices && !expired && <p>更换设备将立即撤销原设备的访问权限。</p>}
        <details><summary>{previous.lan ? "局域网" : previous.tunnel || previous.quick ? "外网" : "本机"} · {shared.length ? "已共享 " + shared.length + " 个项目" : "仅上传新录音"}</summary>
          <code>{new URL(link.url).origin}</code>
          {shared.map(file => <p key={file} title={file}>{projectName(file)}</p>)}
        </details>
        {inviting && link.fingerprint && <details><summary>首次连接 · 核对证书指纹</summary>
          <p>先核对临时证书的 SHA-256 指纹，确认一致后再信任。</p><code>{link.fingerprint}</code>
        </details>}
        {link.imported.length > 0 && <div className="remote-files"><strong>新上传的录音</strong>
          {link.imported.map(file => <div key={file} className="remote-row"><span title={file}>{projectName(file)}</span>
            {onOpen && <button onClick={() => { dialog.current?.close(); onOpen(sourcePrefix + file); }}>打开</button>}
          </div>)}</div>}
        <button className="remote-stop" disabled={busy} onClick={() => change()}>{expired ? "返回设置" : "停止共享"}</button>
      </section>}
      {error && <p role="alert">{error}</p>}
    </dialog>
  </>;
}
