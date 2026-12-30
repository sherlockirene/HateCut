import { partialCoverage } from "../../../shared/speechQueue";
import { Play, Scissors, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { directFine, fineStatus, smoothJoins, stopFine, type FineTask, type FineSettings, type Version } from "../../../platform/suggestions";
import { onRemoteResume } from "../../../platform/remoteSession";
import { projectError } from "../../projects/projectError";
import SuggestionsDialog from "./SuggestionsDialog";
import FineEditView from "./FineEditView";
import "./FineEditDialog.css";

import { finePhases as phases, finePercent } from "../../../shared/fineProgress";

function message(job: FineTask) {
  if (job.phase === "stopped") return "已停止，音频未改变。";
  if (job.phase === "interrupted") return "任务中断，请重新开始。";
  if (job.phase === "failed") return "精剪未提交，请核对工程版本后重试。";
  if (!job.vadReady) return "未启用原生语音检测，音频未改变。请在主机安装推荐组件。";
  if (job.muted) return "工程包含静音区，已跳过精剪。";
  const model = job.enhancement === "unavailable" ? "口癖模型不可用，已使用基础规则。" :
    job.enhancement === "active" ? "已使用口癖模型。" : "";
  const result = job.appliedCount
    ? "已处理 " + job.appliedCount + " 处，缩短 " + ((job.savedMs ?? 0) / 1000).toFixed(2) + " 秒。"
    : job.skippedTrack ? "请切换到合并音轨后再试。"
    : job.skippedTiming ? "部分片段没有准确字界，可在语音处理详情中补做对齐。"
    : job.candidateCount ? "候选片段均未通过剪辑检查。" : "本次没有找到符合设置的片段。";
  const detail = [
    job.candidateCount != null && `候选 ${job.candidateCount} 处`,
    !!job.skippedMuted && `保护静音区 ${job.skippedMuted} 处`,
    !!job.skippedProtected && `保护必留内容 ${job.skippedProtected} 处`,
    !!job.skippedTrack && `非混音轨跳过 ${job.skippedTrack} 处`,
    !!job.skippedTiming && `字界不足跳过 ${job.skippedTiming} 处`,
    !!job.skippedRestored && `保护已恢复内容 ${job.skippedRestored} 处`,
  ].filter(Boolean).join(" · ");
  return result + (detail ? " " + detail + "。" : "") + model;

}
type Props = {
  path: string; revision: number; change?: number; smooth: boolean; rate: number;
  listen?(seconds: number): void;
  host: HTMLElement | null; stop(): void; locate(seconds: number): void; reveal(): void;
  refresh(version: Version): Promise<void>; undo?: () => void;
};

export default function FineEditDialog(props: Props) {
  const { path, revision, change = 0, smooth, host, refresh } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [check, setCheck] = useState<FineTask["readiness"]>();
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const inspection = useRef(0);
  const [review, external] = useState(false);
  const [job, update] = useState<FineTask>({phase:"idle"});
  const [error, fail] = useState("");
  const [offline, disconnect] = useState(false);
  const [submitting, submit] = useState(false);
  const [saving, wait] = useState(false);
  const [hidden, hide] = useState<string>();
  const live = useRef(true);
  const generation = useRef(0);
  const pending = useRef(false);
  const known = useRef("");
  const previous = useRef("");
  const active = !!phases[job.phase];
  const current = job.revision === revision && job.change === change;
  const finished = !active && job.phase !== "idle" && (job.ticket ?? job.phase) !== hidden &&
    (job.phase !== "done" || current || submitting);
  const percent = finePercent(job);
  const read = useCallback(async () => {
    const seq = ++generation.current;
    try {
      const result = await fineStatus(path);
      if (!live.current || seq !== generation.current || !result) return;
      disconnect(false);
      if (pending.current && !phases[result.phase] && (!result.ticket || result.ticket === previous.current)) return;
      if (!known.current && !pending.current && !phases[result.phase]) hide(result.ticket ?? result.phase);
      known.current = result.ticket ?? "idle";
      update(old => old.phase === result.phase && old.ticket === result.ticket && !phases[old.phase] ? old : result);
    } catch {
      if (live.current && seq === generation.current) disconnect(true);
    }
  }, [path]);
  useEffect(() => {
    live.current = true;
    const resume = onRemoteResume(read);
    void read();
    return () => { live.current = false; generation.current++; resume(); };
  }, [read]);
  useEffect(() => {
    let alive = true;
    let timer: number;
    const run = async () => {
      if (!document.hidden) await read();
      if (alive) schedule();
    };
    const schedule = () => { timer = window.setTimeout(run, active ? 850 : 12000); };
    schedule();
    return () => { alive = false; clearTimeout(timer); };
  }, [active, read]);
  function show() {
    props.stop();
    dialog.current?.showModal();
    inspect();
  }
  function inspect() {
    const id = ++inspection.current;
    setChecking(true);
    setCheckFailed(false);
    setCheck(undefined);
    void fineStatus(path, true).then(result => {
      if (!live.current || inspection.current !== id) return;
      setCheck(result.readiness);
      disconnect(false);
    }).catch(() => {
      if (live.current && inspection.current === id) setCheckFailed(true);
    }).finally(() => {
      if (live.current && inspection.current === id) { setChecking(false); void read(); }
    });
  }
  async function start(settings: FineSettings) {
    if (active || pending.current || checking || checkFailed || offline || check?.vadReady === false) return;
    submit(true);
    pending.current = true;
    previous.current = known.current;
    generation.current++;
    fail(""); hide(undefined);
    update({phase:"prepare"});
    try {
      const result = await directFine(path, {revision,change}, settings);
      if (!live.current) return;
      generation.current++;
      known.current = result.ticket ?? "";
      update(result);
      if (result.appliedCount && result.revision !== undefined && result.change !== undefined) {
        await refresh({revision:result.revision,change:result.change});
      }
    } catch (e) {
      if (!live.current) return;
      pending.current = false;
      fail(projectError(e));
      await read();
    } finally { pending.current = false; submit(false); }
  }
  async function cancel() {
    if (!job.ticket) return;
    const ticket = job.ticket;
    try {
      const result = await stopFine(path, ticket);
      generation.current++;
      if (live.current) update(result);
    } catch (e) {
      fail(projectError(e));
      await read();
    }
  }
  async function toggle() {
    wait(true); fail("");
    try { await refresh(await smoothJoins(path,{revision,change},!smooth)); }
    catch (e) { fail(projectError(e)); }
    finally { wait(false); }
  }
  const close = () => dialog.current?.close();
  function reset() { hide(job.ticket ?? job.phase); fail(""); }
  const label = active ? phases[job.phase] + (percent === undefined ? "…" : " " + percent + "%") :
    job.phase === "done" ? (job.appliedCount ? "精剪完成" : job.outcome === "unavailable" ? "精剪未执行" : "精剪未改动") : "查看精剪结果";
  return <>
    <button className="editor-icon" title="自动精剪" aria-label="自动精剪" onClick={show}><Scissors size={18}/></button>
    {host && (active || finished) && createPortal(<button className="fine-status" onClick={show}>
      <Scissors size={13}/>{offline ? "精剪 · 重连中" : label}
      {active && <progress aria-label="精剪阶段进度" max={100} value={percent}/>}
    </button>,host)}
    {createPortal(<dialog className="direct-fine" ref={dialog} aria-label="自动精剪">
      <header><h2>自动精剪</h2><button aria-label="关闭精剪" onClick={close}><X size={18}/></button></header>
      {offline && <p role="alert">无法读取主机状态，正在重连。请勿重复提交。</p>}
      {error && job.phase !== "stopped" && <p role="alert">{error}</p>}
      {active && <section>
        <strong role="status">{label}</strong>
        <progress aria-label="当前阶段进度" max={100} value={percent}/>
        <p>{!!job.total && <>{job.processed} / {job.total}　</>}{job.count ? "已找到 " + job.count + " 处" : "完成后统一应用，可整批撤销。"}</p>
        <footer><button disabled={!job.ticket || job.phase === "saving" || offline}
          onClick={() => void cancel()}>停止精剪</button>
          <button className="fine-primary" onClick={close}>收起到状态栏</button></footer>
      </section>}
      {finished && <section>
        <strong>{label}</strong><p role="status">{message(job)}</p>
        {!!job.appliedCount && current && job.breakdown && <div className="fine-breakdown">
          {Object.entries({filler:"口癖", repeated_start:"重复起句", pause:"长停顿"}).map(([key, title]) => {
            const amount = job.breakdown?.[key];
            const frame = job.sampleFrames?.[key];
            if (!amount) return null;
            return <div key={key} className="fine-actions">
              <span>{title} · {amount} 处</span>
              {frame != null && props.listen && <button aria-label={"试听" + title + "剪口"} onClick={() => {
                close(); props.listen?.(frame / props.rate);
              }}><Play size={14} aria-hidden /> 试听</button>}
            </div>;
          })}
        </div>}
        {!!job.appliedCount && <div className="fine-actions">
          <button onClick={() => { close(); props.reveal(); }}>查看剪辑痕迹</button>
          {current && props.undo && <button onClick={() => { reset(); close(); props.undo?.(); }}>撤销本次精剪</button>}
        </div>}
        <footer><button onClick={reset}>调整后再剪</button><button className="fine-primary" onClick={() => {reset(); close();}}>完成</button></footer>
      </section>}
      <div hidden={active || finished}>
        {submitting && <small role="status">正在结束上一次任务…</small>}
        {checking ? <small role="status">正在检查主机语音组件…</small> :
          check && <small>{check.jobs.map(job => {
            const coverage = partialCoverage(job);
            return coverage && <span key={job.assetId + ":" + job.stream}>
              音轨 {job.stream} {coverage}，仅处理已有文稿。 </span>;
          })}</small>}
        {!checking && (checkFailed || offline || check?.vadReady === false) && <p role="alert">
          {offline || checkFailed ? "无法检查主机。" : "未启用原生语音检测，请在主机检查语音组件。"}
          <button onClick={inspect}>重新检查</button></p>}
        <FineEditView modelReady={check?.enhancement} disabled={checking || checkFailed || check?.vadReady === false || offline || saving || submitting} analyze={settings => void start(settings)} />
        <details><summary>工程音频</summary>
          <label>剪口平滑<input name="smooth" type="checkbox" disabled={saving || offline} checked={smooth} onChange={() => void toggle()}/></label>
          <small>立即应用于试听和导出。剪口两侧各淡化 3 毫秒，可撤销。</small>
        </details>
        <button className="fine-external" onClick={() => { close(); external(true); }}>核对外部建议</button>
      </div>
    </dialog>,document.body)}
    {review && createPortal(<SuggestionsDialog {...props} close={() => external(false)}/>,document.body)}
  </>;
}
