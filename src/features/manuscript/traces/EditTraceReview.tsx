import type { CutFrames, DeletedAccess } from "../../../shared/cutAudio";
import { DeletedAudio, RegionAudition } from "./DeletedAudio";
import * as Tabs from "@radix-ui/react-tabs";
import { ChevronLeft, ChevronRight, LocateFixed } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { tracePage, type ReviewTrace } from "./traceEntries";
import "../speech/SpeechProgress.css";
import "./EditTraceReview.css";

const kindLabel = (trace: ReviewTrace) => trace.kind === "move" ? "移动" : "删除";
const reason = (trace: ReviewTrace) => trace.reason || "未记录理由";

export function EditTraceDetail({ audio, textRange, trace, previous, next, peer, restore, locateCut, adjust, selection, context, close }: {
  audio?: DeletedAccess; textRange?: CutFrames;
  trace: ReviewTrace; previous?: () => void; next?: () => void;
  peer?: { label: string; jump(): void }; restore?: () => Promise<void>;
  adjust?(edge: "left" | "right"): void;
  locateCut?: () => void; selection?: boolean; context?: string; close(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [panel, setPanel] = useState<"audio">();
  const available = !trace.group && audio && trace.canRestore && trace.audioFrames && trace.kind.startsWith("delete");
  const showAudio = panel === "audio" && available;
  const action = trace.group
    ? audio?.restoreGroup && (!selection || textRange)
      ? () => audio.restoreGroup!(trace.group!, selection ? textRange : undefined)
      : undefined
    : restore;
  const [needsBoundary, setNeedsBoundary] = useState(false);

  async function apply(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNeedsBoundary(false);
    try { await action(); close(); }
    catch (failure) {
      const missing = selection && typeof failure === "object" && failure && "code" in failure &&
        failure.code === "DELETE_RESTORE_ALIGNMENT_REQUIRED";
      setNeedsBoundary(Boolean(missing));
      if (missing && available) setPanel("audio");
      setError(missing ? (available
        ? "缺少字级对齐，音频未改变。请在原音波形上拖选，试听确认后点击「恢复选区」。"
        : "缺少字级对齐，音频未改变。请改选完整字幕句，或取消选区后查看整段删痕。") :
        typeof failure === "object" && failure && "message" in failure ? String(failure.message) : "无法恢复此处。");
    } finally { setBusy(false); }
  }
  return <div className="trace-detail">
    <div className="trace-detail-heading">
      <strong>{selection ? "恢复所选文字" : kindLabel(trace) + "痕迹"}</strong>
      {!selection && <nav aria-label="切换剪辑痕迹">
        <button type="button" aria-label="上一处" title="上一处" disabled={!previous || busy} onClick={previous}><ChevronLeft size={15} /></button>
        <button type="button" aria-label="下一处" title="下一处" disabled={!next || busy} onClick={next}><ChevronRight size={15} /></button>
      </nav>}
    </div>
    {!selection && <p className="trace-reason">{reason(trace)}</p>}
    {!selection && trace.text && <details><summary>{trace.text}</summary><p>{trace.text}</p></details>}
    {!selection && context && <p className="trace-context" aria-label="剪口上下文">{context}</p>}
    {error && <p role="alert">{error}</p>}
    {showAudio && <DeletedAudio key={trace.id + ":" + audio!.revision} access={audio!} id={trace.id}
      total={trace.audioFrames!} selection={textRange} busy={busy} apply={apply} />}
    {needsBoundary && !showAudio && locateCut && <button type="button" onClick={locateCut}>在时间线定位剪口</button>}
    <footer>
      {!showAudio && trace.canRestore && audio?.listenGroup && Boolean(trace.audioFrames) && (!selection || textRange) &&
        <RegionAudition key={JSON.stringify([audio.revision, trace.id, trace.group, textRange])}
          access={audio} id={trace.id} ids={trace.group ?? [trace.id]} total={trace.audioFrames!} selection={textRange} busy={busy} />}
      {Boolean(available) && <button type="button" disabled={busy} aria-expanded={Boolean(showAudio)}
        onClick={() => setPanel(showAudio ? undefined : "audio")}>{showAudio ? "收起原音" : "查看原音"}</button>}
      {!showAudio && adjust && (["left","right"] as const).map(edge => trace.cutJoin?.[edge] &&
        <button key={edge} disabled={busy} onClick={() => adjust(edge)}>微调{edge === "left" ? "左" : "右"}剪口</button>)}
      {peer && <button type="button" onClick={peer.jump} disabled={busy}>{peer.label}</button>}
      {showAudio ? null : action && trace.canRestore
        ? <button className="trace-restore" type="button" disabled={busy} onClick={() => void apply(action)}>
          {busy ? "正在恢复…" : trace.kind === "move" ? "放回原位" : selection ? "恢复所选文字和音频" : "恢复整段"}
        </button>
        : <small>{trace.canRestore === false ? "原位置或内容已有改动，无法安全恢复。" : "此处暂无可用的恢复操作。"}</small>}
    </footer>
  </div>;
}

export function EditTraceSidebar({ traces, active, locate }: {
  traces: readonly ReviewTrace[]; active?: string; locate(trace: ReviewTrace): void;
}) {
  const [filter, setFilter] = useState("all");
  const panel = useRef<HTMLElement>(null);
  const [page, setPage] = useState(0);
  function go(next: number) {
    if (panel.current) panel.current.scrollTop = 0;
    setPage(next);
  }
  const { items: entries, index, pages, count } = tracePage(traces, filter, page);
  return <aside ref={panel} className="speech-review-sidebar" aria-label="剪辑痕迹总览">
    <header className="trace-list-header">
      <label>筛选<select value={filter} onChange={event => { go(0); setFilter(event.target.value); }}>
        <option value="all">全部痕迹</option><option value="fine">自动精剪</option><option value="delete">删除</option><option value="move">移动</option>
      </select></label>
      <span>{count} 处</span>
    </header>
    {entries.length === 0 ? <p>这里还没有剪辑痕迹。</p> :
      <div key={filter + index} className="speech-issues"><ul className="speech-issue-list trace-list">{entries.map(trace =>
        <li key={trace.id}><button type="button" className="speech-issue-entry trace-entry" aria-pressed={active === trace.id}
          onClick={() => locate(trace)}>
          <strong className="trace-reason">{reason(trace)}</strong>
          <span className="speech-issue-meta">{kindLabel(trace)}<LocateFixed size={13} aria-hidden="true" /></span>
          {trace.text && <span className="trace-excerpt">{trace.text}</span>}
        </button></li>)}</ul></div>}
    {pages > 1 && <nav className="trace-pages" aria-label="剪辑痕迹分页">
      <button disabled={!index} onClick={() => go(index - 1)}>上一页</button>
      <span>{index + 1} / {pages}</span>
      <button disabled={index + 1 >= pages} onClick={() => go(index + 1)}>下一页</button>
    </nav>}
  </aside>;
}

export function EditorReviewTabs({ tab, setTab, speech, traces }: {
  tab: "speech" | "traces"; setTab(tab: "speech" | "traces"): void; speech?: ReactNode; traces: ReactNode;
}) {
  return <Tabs.Root id="editor-review-sidebar" className="editor-review-tabs" value={tab} onValueChange={value => {
    if (value === "speech" || value === "traces") setTab(value);
  }}>
    <Tabs.List className="sidebar-tabs" aria-label="核对总览">
      {speech && <Tabs.Trigger value="speech">语音核对</Tabs.Trigger>}
      <Tabs.Trigger value="traces">剪辑痕迹</Tabs.Trigger>
    </Tabs.List>
    {speech && <Tabs.Content value="speech" className="trace-tab-content">{speech}</Tabs.Content>}
    <Tabs.Content value="traces" className="trace-tab-content">{traces}</Tabs.Content>
  </Tabs.Root>;
}
