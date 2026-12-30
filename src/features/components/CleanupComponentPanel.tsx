import { useEffect, useState } from "react";
import { cleanupComponent, cleanupProgress } from "../../platform/nativeComponents";
import { formatCacheBytes } from "../projects/projectFiles";

export function CleanupComponentPanel() {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof cleanupComponent>>>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [progress, setProgress] = useState<Awaited<ReturnType<typeof cleanupProgress>>>();
  useEffect(() => {
    if (busy !== "install") return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await cleanupProgress();
        if (!closed) setProgress(next);
      } catch { /* The installer reports any final error. */ }
      if (!closed) timer = setTimeout(poll, 500);
    }
    void poll();
    return () => { closed = true; clearTimeout(timer); };
  }, [busy]);
  async function request(op: Parameters<typeof cleanupComponent>[0]) {
    if (busy) return;
    setProgress(null);
    setBusy(op);
    setError("");
    setConfirm(false);
    try { setInfo(await cleanupComponent(op)); }
    catch (e) { setError((e as Error)?.message || "口癖模型操作失败，请重试。"); }
    finally { setBusy(""); }
  }
  return <details className="component-network" onToggle={e => {
    if (e.currentTarget.open) void request("inspect");
    else setConfirm(false);
  }}>
    <summary>口癖识别 · LLMLingua-2</summary>
    <p>可选。使用本机原生语音组件，在自动精剪中辅助判断“就是”“然后”等表达。仅下载模型，不上传文稿。</p>
    <p role="status">{busy === "install" ? "正在下载并校验…" : busy ? "正在检查…" : info &&
      [info.version, formatCacheBytes(info.bytes), info.installed ? "已安装" : info.present ? "需要修复" : "未安装"].join(" · ")}</p>
    {busy === "install" && <div className="network-progress">
      <progress aria-label="口癖模型安装进度" max={progress?.total || 1} value={progress?.received} />
      {progress && <small>{progress.phase === "verify" ? "正在校验" : "正在下载"} · {formatCacheBytes(progress.received)} / {formatCacheBytes(progress.total)}</small>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {!busy && (confirm ? <>
      <button type="button" onClick={() => setConfirm(false)}>取消</button>
      <button type="button" onClick={() => void request("remove")}>确认移除口癖模型</button>
    </> : <>
      {!info && <button type="button" onClick={() => void request("inspect")}>重新检查口癖模型</button>}
      {info && !info.installed && <button type="button" onClick={() => void request("install")}>
        {info.present ? "修复口癖模型" : "安装口癖模型"}</button>}
      {info?.present && <button type="button" onClick={() => setConfirm(true)}>移除口癖模型</button>}
    </>)}
  </details>;
}
