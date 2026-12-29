import { ListChecks, X, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import FineEditView from "./FineEditView";
import { analyzeFineEdit, smoothJoins, type FineSettings, decideSuggestions, listSuggestions, previewSuggestions, suggestionAudio,
  type Batch, type Collection, type Preview, type Suggestion, type Version } from "../../../platform/suggestions";
import { onRemoteResume } from "../../../platform/remoteSession";
import { taxonomy } from "../../manuscript/annotations/marks";
import { AudioSession } from "../../playback/audioSession";
import { projectError } from "../../projects/projectError";
import { clockLabel } from "../../timeline/WorkspaceTimeline";
import "./SuggestionsDialog.css";

type Props = { revision: number; change?: number; path: string; rate: number; stop: () => void; locate: (seconds: number) => void;
  refresh: (version: Version) => Promise<void> };
const labels = { pending: "待审", stale: "已失效，请核对原话或必留标记", accepted: "已接受", dismissed: "已忽略" };
function action({ operation: op }: Suggestion) {
  if (op.op === "pause") return "缩短停顿";
  if (op.op === "delete") return "删除";
  if (op.op === "replace") return "保留「" + op.target + "」";
  return op.before ? "移至「" + (op.before.quote ?? op.before.from?.quote) + "」之前" : "移至末尾";
}

export default function SuggestionsDialog(props: Props) {
  const [open, show] = useState(false);
  return <>
    <button type="button" className="editor-icon" title="剪辑建议" aria-label="剪辑建议"
      onClick={() => { props.stop(); show(true); }}><ListChecks size={18} /></button>
    {open && createPortal(<Review {...props} close={() => show(false)} />, document.body)}
  </>;
}

function Review({ path, rate, revision, change, locate, refresh, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const audio = useRef(new AudioSession());
  const pending = useRef<AbortController | null>(null);
  const [playing, play] = useState("");
  const [data, display] = useState<Collection>();
  const [ids, select] = useState<number[]>([]);
  const [category, filter] = useState("");
  const [history, past] = useState(false);
  const [checked, preview] = useState<{ batch: Batch; result: Preview }>();
  const [error, fail] = useState("");
  const [offline, disconnected] = useState(false);
  const [notice, inform] = useState("");
  const [busy, wait] = useState(false);
  const generation = useRef(0);
  const lock = useRef(false);
  const reading = useRef(false);
  const last = useRef("");
  const stop = useCallback(() => {
    pending.current?.abort();
    audio.current.stop();
    play("");
  }, []);
  const load = useCallback(async () => {
    if (lock.current) return;
    reading.current = true;
    const id = ++generation.current;
    try {
      const result = await listSuggestions(path);
      if (generation.current !== id) return;
      disconnected(false);
      const stamp = JSON.stringify(result);
      if (last.current !== stamp) {
        last.current = stamp;
        stop();
        select([]);
        preview(undefined);
        display(result);
      }
    } catch {
      if (generation.current === id) {
        stop();
        preview(undefined);
        disconnected(true);
      }
    } finally {
      if (generation.current === id) reading.current = false;
    }
  }, [path, stop]);

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const session = audio.current;
    const resume = onRemoteResume(load);
    const timer = setInterval(() => { if (!document.hidden && !reading.current) void load(); }, 5000);
    return () => {
      generation.current++;
      clearInterval(timer);
      resume();
      pending.current?.abort();
      session.close();
      modal.close();
    };
  }, [load]);
  useEffect(() => { void load(); }, [load, revision, change]);
  const entries = data?.items ?? [];
  const group = entries.filter(item => history === (item.status === "dismissed" || item.status === "accepted"));
  const rows = group.filter(item => checked ? checked.batch.ids.includes(item.id) : !category || item.kind === category);
  const disabled = busy || offline;
  const batch = (selected: number[]): Batch => ({ revision: data!.revision, change: data!.change, ids: selected });

  async function listen(row: Suggestion, edited: boolean) {
    const key = row.id + (edited ? "after" : "before");
    stop();
    if (playing === key) return;
    fail("");
    play(key);
    const controller = new AbortController();
    pending.current = controller;
    try {
      await audio.current.play(async ctx => ctx.decodeAudioData(await suggestionAudio(path, batch([row.id]), edited, controller.signal)),
        () => play(""));
    } catch (e) {
      if (!controller.signal.aborted) { fail(projectError(e)); play(""); void load(); }
    }
  }

  async function run(op: "preview" | "apply" | "dismiss" | "smooth" | "analyze", selected: number[], settings?: FineSettings) {
    if (lock.current || !data || offline) return;
    lock.current = true;
    generation.current++;
    stop();
    wait(true);
    inform(op === "analyze" ? "正在检查文稿和停顿…" : "");
    fail("");
    try {
      const request = batch(selected);
      const version = { revision: data.revision, change: data.change };
      if (op === "analyze" && settings) {
        const result = await analyzeFineEdit(path, version, settings);
        const model = result.enhancement === "unavailable" ? "口癖模型不可用，已使用规则。" :
          result.enhancement === "active" ? "已使用口癖模型。" : "";
        filter("");
        if (result.appliedCount) {
          await refresh(result);
          inform(model + `已精剪 ${result.appliedCount} 处，缩短 ${(result.savedMs / 1000).toFixed(2)} 秒。可在编辑器整批撤销。`);
        } else if (settings.automatic) {
          inform(model + (result.vadReady ? "没有可自动处理的片段，音频未改动。" : "未启用原生语音检测，仅生成建议，音频未改动。"));
        } else {
          inform(model + (result.count ? "新增 " + result.count + " 条待审建议" : "未发现新的可处理建议"));
        }
      } else if (op === "smooth") {
        await refresh(await smoothJoins(path, version, !data.smooth));
      } else if (op === "preview") {
        const result = await previewSuggestions(path, request);
        select(selected);
        preview({ batch: request, result });
      } else {
        if (op === "apply" && !checked) return;
        const result = await decideSuggestions(path, request, op === "apply" ? checked!.result.plan : undefined);
        preview(undefined);
        select([]);
        if (op === "apply") await refresh(result);
      }
    } catch (e) {
      preview(undefined);
      inform("");
      fail(projectError(e) + " 请核对最新建议和处理记录。");
    } finally {
      lock.current = false;
      wait(false);
      void load();
    }
  }

  function switchGroup(value: boolean, kind = "") {
    stop();
    past(value);
    filter(kind);
    select([]);
    preview(undefined);
    fail("");
  }

  return <dialog ref={dialog} className="suggestion-center" aria-label="剪辑建议"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header><h2>剪辑建议</h2>
      <button aria-label="刷新建议" disabled={busy} onClick={() => { fail(""); void load(); }}><RefreshCw size={16} /></button>
      <button aria-label="关闭建议" disabled={busy} onClick={close}><X size={18} /></button>
    </header>
    <nav>
      <button aria-pressed={!history} disabled={busy} onClick={() => switchGroup(false)}>待处理</button>
      <button aria-pressed={history} disabled={busy} onClick={() => switchGroup(true)}>处理记录</button>
      <select value={category} disabled={busy} aria-label="筛选建议" onChange={e => switchGroup(history, e.target.value)}>
        <option value="">全部类型</option>
        {taxonomy.types.filter(t => group.some(row => row.kind === t.code)).map(t =>
          <option key={t.code} value={t.code}>{t.label}</option>)}
      </select>
    </nav>
    {data && <div hidden={history || !!checked} className="fine-panel"><FineEditView disabled={disabled} smooth={data.smooth}
      analyze={settings => void run("analyze", [], settings)} toggle={() => void run("smooth", [])} /></div>}
    {notice && <p role="status">{notice}</p>}
    {(offline || error) && <p role="alert">{offline ? "暂时无法读取建议，恢复连接后将自动刷新。" : error}</p>}
    <section>
      {!data && !offline && <p>正在读取建议…</p>}
      {data && !rows.length && <p>{history ? "还没有处理记录" : "暂无待处理建议。可展开上方的自动精剪，或在 Codex 中说「找出重复起句，提交到剪辑建议中心，先别改音频」。"}</p>}
      {rows.map(row => <article key={row.id} data-selected={ids.includes(row.id)}>
        <label>
          {row.status === "pending" && <input type="checkbox" disabled={disabled || !!checked || (ids.length >= 100 && !ids.includes(row.id))} checked={ids.includes(row.id)}
            onChange={e => select(e.target.checked ? [...ids, row.id] : ids.filter(id => id !== row.id))} />}
          <strong>{row.original}</strong>
        </label>
        <small>{taxonomy.types.find(t => t.code === row.kind)?.label} · {action(row)} · {row.relocated ? "已重新定位" : labels[row.status]}</small>
        {row.operation.reason && <p>{row.operation.reason}</p>}
        {!history && <div>
          {row.frame != null && <>
            <button disabled={disabled} onClick={() => { close(); locate(row.frame! / rate); }}>{clockLabel(row.frame / rate, true)} 定位</button>
            {[false, true].map(edited => <button key={String(edited)} disabled={disabled} onClick={() => void listen(row, edited)}>
              {playing === row.id + (edited ? "after" : "before") ? "停止" : edited ? "听试剪" : "听原音"}</button>)}
            {!checked && <button disabled={disabled} onClick={() => void run("preview", [row.id])}>试剪</button>}
          </>}
          {!checked && <button disabled={disabled} onClick={() => void run("dismiss", [row.id])}>忽略</button>}
        </div>}
      </article>)}
    </section>
    {!history && rows.length > 0 && <footer>
      {checked ? <>
        <strong>试剪 {checked.batch.ids.length} 项 · 缩短 {((checked.result.beforeMs - checked.result.afterMs) / 1000).toFixed(2)} 秒</strong>
        <div className="suggestion-joins">{checked.result.changes.flatMap(c => c.joins).map((j, index) =>
          <p key={index}>{j.left} │ {j.right}</p>)}</div>
        <small>应用前自动保存快照，可整批撤销。</small>
        <div><button disabled={busy} onClick={() => preview(undefined)}>返回</button>
          <button className="confirm-change" disabled={disabled} onClick={() => void run("apply", checked.batch.ids)}>确认应用</button></div>
      </> : <div>
        <button disabled={disabled} onClick={() => select(ids.length ? [] : rows.filter(r => r.status === "pending").slice(0, 100).map(r => r.id))}>
          {ids.length ? "取消选择" : rows.length > 100 ? "选择前 100 项" : "全选"}</button>
        <button disabled={disabled || !ids.length} onClick={() => void run("dismiss", ids)}>忽略所选</button>
        <button className="confirm-change" disabled={disabled || !ids.length || ids.length > 100}
          onClick={() => void run("preview", ids)}>试剪所选（{ids.length}）</button>
      </div>}
    </footer>}
  </dialog>;
}
