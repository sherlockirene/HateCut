import { AudioSession } from "../../playback/audioSession";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { TimelineWaveform } from "../../timeline/TimelineWaveform";
import { clockLabel } from "../../timeline/WorkspaceTimeline";
import { cutAudioRate, cutLinePath, type CutAudioAccess, type CutAudioPlan, type CutEdge } from "../../../shared/cutAudio";
import { projectError } from "../../projects/projectError";
import "./CutAudioWave.css";

export function CutEndpoint({ deleteId, edge, access, close }: {
  deleteId: string; edge: CutEdge; access: CutAudioAccess; close(): void;
}) {
  const api = useRef(access);
  api.current = access;
  const [plan, setPlan] = useState<CutAudioPlan>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void api.current.prepare({ kind: "endpoint", deleteId, edge }).then(prepared => {
      if (active) setPlan(prepared);
    }, failure => { if (active) setError(projectError(failure)); });
    return () => { active = false; };
  }, [deleteId, edge]);

  return <div className="trace-detail cut-audio">
    <strong>{edge === "left" ? "删段起点" : "删段终点"}</strong>
    {error ? <small role="alert">{error}</small> : plan ? <CutAudioWave plan={plan} edge={edge} access={access} close={close} /> :
      <small role="status">正在读取这一端的原音波形…</small>}
  </div>;
}

export function cutDisplayRange(plan: Pick<CutAudioPlan, "display" | "original" | "shade">, edge: CutEdge, frame: number) {
  const { display } = plan;
  const editedEdge = edge === "left" ? "start" : "end";
  const removed = { ...plan.original, [editedEdge]: frame };
  const shaded = { ...(plan.shade ?? plan.original), [editedEdge]: frame };
  const percent = (value: number) => Math.max(0, Math.min(100, (value - display.start) * 100 / (display.end - display.start)));
  return { removed, line: percent(frame), left: percent(shaded.start), right: percent(shaded.end) };
}

export function availableCutFrames(plan: Pick<CutAudioPlan, "window" | "display" | "waveformSpan" | "original">, edge: CutEdge) {
  const display = plan.waveformSpan ?? plan.display;
  return {
    start: Math.max(display.start, plan.window.start, edge === "right" ? plan.original.start + 1 : 0),
    end: Math.min(display.end, plan.window.end, edge === "left" ? plan.original.end - 1 : display.end),
  };
}

export function snapCutFrame(frame: number, words: { start: number; end: number }[], tolerance: number) {
  let nearest = frame;
  for (const edge of words.flatMap(word => [word.start, word.end])) {
    const distance = Math.abs(frame - edge);
    if (distance <= tolerance) { nearest = edge; tolerance = distance; }
  }
  return nearest;
}

function CutAudioWave({ plan, edge, access, close }: {
  plan: CutAudioPlan; edge: CutEdge; access: CutAudioAccess; close(): void;
}) {
  const [session] = useState(() => new AudioSession());
  const api = useRef(access);
  api.current = access;
  const initial = edge === "left" ? plan.original.start : plan.original.end;
  const [frame, setFrame] = useState(initial);
  const [sound, setSound] = useState<"idle" | "loading" | "playing">("idle");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const levels = plan.detail;
  const display = plan.waveformSpan ?? plan.display;
  const allowed = availableCutFrames(plan, edge);
  const { start: earliest, end: latest } = allowed;
  const usable = Boolean(levels?.length) && plan.adjustable && earliest < latest;
  const shown = cutDisplayRange({ ...plan, display }, edge, frame);

  useEffect(() => () => session.close(), [plan, session]);

  async function apply() {
    if (saving || !usable || frame === initial) return;
    session.stop();
    setSound("idle");
    setSaving(true);
    setError("");
    try { await access.apply(plan, shown.removed); close(); }
    catch (failure) { setError(projectError(failure)); }
    finally { setSaving(false); }
  }

  async function listen() {
    if (sound !== "idle") { session.stop(); setSound("idle"); return; }
    setError("");
    setSound("loading");
    try {
      api.current.stopPlayback();
      await session.play(async (audio, current) => {
        const bytes = await api.current.audition(plan, shown.removed);
        if (!current()) return;
        const data = Array.isArray(bytes) ? Uint8Array.from(bytes).buffer : bytes;
        return audio.decodeAudioData(data);
      }, () => setSound("idle"), () => setSound("playing"));
    } catch (failure) {
      setError(projectError(failure));
      setSound("idle");
    }
  }

  function move(value: number | ((previous: number) => number)) {
    session.stop();
    setSound("idle");
    setFrame(previous => Math.min(latest, Math.max(earliest, typeof value === "number" ? value : value(previous))));
  }

  const delta = Math.round((frame - initial) * 1000 / cutAudioRate);
  const percent = (n: number) => Math.min(100, Math.max(0, (n - display.start) * 100 / (display.end - display.start))) + "%";
  const shade = {
    "--cut-from": shown.left + "%", "--cut-to": shown.right + "%", "--cut-line": shown.line + "%",
    "--cut-limit-start": percent(earliest), "--cut-limit-end": percent(latest),
  } as CSSProperties;
  const sourceTime = clockLabel(frame / cutAudioRate);
  const words = (plan.boundary?.words ?? []).filter(word => word.start >= display.start && word.end <= display.end);
  const before = words.filter(word => word.end <= frame).slice(-6).map(word => word.text).join("");
  const after = words.filter(word => word.start >= frame).slice(0, 6).map(word => word.text).join("");
  const side = (left: boolean) => plan.shade ? (left === (edge === "left") ? "保留" : "删除") : (left ? "边界前" : "边界后");
  return <>
    <small className="cut-source-clock">原音 {sourceTime}</small>
    <div className="cut-context">
      <div><small>{side(true)}</small><span>{before || "无可核对文字"}</span></div>
      <div><small>{side(false)}</small><span>{after || "无可核对文字"}</span></div>
    </div>
    {levels?.length ? <div className="cut-audio-plot" style={shade}>
      <div className="cut-audio-shading" aria-hidden="true" />
      {usable && <div className="cut-audio-limits" aria-hidden="true" />}
      <TimelineWaveform levels={levels} length={(display.end - display.start) / cutAudioRate} active={false} />
      <svg className="cut-wave-line" viewBox="0 0 12 22" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <path d={cutLinePath} vectorEffect="non-scaling-stroke" />
      </svg>
      <input className="cut-position" type="range" aria-label="剪口位置" aria-valuetext={`原音 ${sourceTime}，${delta} 毫秒`}
        min={display.start} max={display.end} step={1} value={frame} disabled={saving || !usable}
        onChange={e => move(snapCutFrame(e.currentTarget.valueAsNumber, words,
          Math.min(2400, 6 * (display.end - display.start) / Math.max(1, e.currentTarget.clientWidth))))}
        onKeyDown={e => {
          if (!["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(e.key)) return;
          e.preventDefault();
          e.stopPropagation();
          const direction = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 1;
          move(value => value + direction * (e.shiftKey ? 2400 : 240));
        }} />
    </div> : <small role="alert">{plan.waveformError ?? "没有可用的局部原音波形。"}</small>}
    {levels?.length && !usable ? <small>这处没有可安全微调的连续边界。</small> : null}
    {usable && (earliest > display.start || latest < display.end) && <small>斜线区域超出这一端可调整的范围。</small>}
    {error && <small role="alert">{error}</small>}
    <footer>
      <button type="button" disabled={saving || !levels?.length} onClick={() => void listen()}>
        {sound === "loading" ? "取消试听" : sound === "playing" ? "停止试听" : "试听保留侧"}
      </button>
      {usable && <button type="button" className="trace-restore" disabled={saving || frame === initial}
        onClick={() => void apply()}>应用剪口</button>}
    </footer>
  </>;
}
