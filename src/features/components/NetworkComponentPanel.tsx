import { NetworkProgress } from "./NetworkProgress";
import { useState } from "react";
import { cloudflareComponent, type NetworkComponent } from "../../platform/nativeRemote";
import { formatCacheBytes } from "../projects/projectFiles";

export function NetworkComponentPanel() {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<NetworkComponent>();
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  async function request(op: "status" | "install" | "remove") {
    if (pending) return;
    setPending(op);
    setError("");
    setConfirm(false);
    try { setInfo(await cloudflareComponent(op)); }
    catch (e) { setError((e as Error)?.message || "网络组件操作失败，请重试。"); }
    finally { setPending(""); }
  }
  return <details className="component-network" onToggle={e => {
    setOpen(e.currentTarget.open);
    if (e.currentTarget.open) void request("status");
    else setConfirm(false);
  }}>
    <summary>外网访问 · Cloudflare Tunnel</summary>
    <p>可选组件，仅在开启外网临时链接时使用。不会安装系统服务。</p>
    {open && <NetworkProgress optional onDone={() => void request("status")} />}
    <p role="status">{pending === "install" ? "正在下载并校验…" : pending ? "正在检查…" : info &&
      [info.version, formatCacheBytes(info.bytes), info.installed ? "已安装" : info.present ? "需要修复" : "未安装"].join(" · ")}</p>
    {error && <p role="alert">{error}</p>}
    {!pending && (confirm ? <>
      <button type="button" onClick={() => setConfirm(false)}>取消</button>
      <button type="button" onClick={() => void request("remove")}>确认移除网络组件</button>
    </> : <>
      {!info && <button type="button" onClick={() => void request("status")}>重新检查网络组件</button>}
      {info && !info.installed && <button type="button" onClick={() => void request("install")}>
        {info.present ? "修复网络组件" : "安装网络组件"}</button>}
      {info?.present && <button type="button" onClick={() => setConfirm(true)}>移除网络组件</button>}
    </>)}
  </details>;
}
