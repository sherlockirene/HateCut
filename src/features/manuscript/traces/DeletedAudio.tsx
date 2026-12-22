import { useEffect, useRef, useState, type PointerEvent } from "react";
import { AudioSession } from "../../playback/audioSession";
import { projectError } from "../../projects/projectError";
import { TimelineWaveform } from "../../timeline/TimelineWaveform";
import { cutAudioRate as rate, type CutFrames, type DeletedAccess, type DeletedView } from "../../../shared/cutAudio";
import "./DeletedAudio.css";

export function audioWindow(start: number, size: number, total: number) {
  const length = Math.min(size, total);
  const from = Math.max(0, Math.min(total - length, Math.round(start)));
  return { start: from, end: from + length };
}

export function dragRange(a: number, b: number, total: number) {
  const start = Math.max(0, Math.min(a, b));
  const end = Math.min(total, Math.max(a, b));
  return start < end ? { start, end } : undefined;
}

type Edge = keyof CutFrames;
export function editedRange(range: CutFrames, edge: Edge, value: string, total: number) {
  const next = Math.round(Number(value) * rate);
  if (!value.trim() || !Number.isFinite(next) || next < 0 || next > total ||
      (edge === "start" ? next >= range.end : next <= range.start)) return;
  return { ...range, [edge]: next };
}

function stamp(frame: number) {
  const ms = Math.round(frame * 1000 / rate);
  return Math.floor(ms / 60000) + ":" + (ms % 60000 / 1000).toFixed(3).padStart(6, "0");
}

type Props = {
  access: DeletedAccess; id: string; total: number; selection?: CutFrames;
  busy: boolean; apply(action: () => Promise<void>): Promise<void>;
};

export function DeletedAudio({ access, id, total, selection, apply, busy }: Props) {
  const [session] = useState(() => new AudioSession(rate));
  const [view, setView] = useState<DeletedView>();
  const [window, setWindow] = useState<CutFrames>();
  const [range, select] = useState<CutFrames>();
  const [draft, setDraft] = useState<{ edge: Edge; value: string; invalid: boolean }>();
  function setRange(value?: CutFrames) {
    setDraft(undefined);
    select(value);
  }
  const [retry, setRetry] = useState(0);
  const [sound, setSound] = useState<"loading" | "playing">();
  const [error, setError] = useState("");
  const drag = useRef<{ at: number; x: number; id: number; previous?: CutFrames } | undefined>(undefined);
  const api = useRef(access);
  api.current = access;
  useEffect(() => () => session.close(), [session]);
  useEffect(() => {
    let current = true;
    setError("");
    const timer = setTimeout(() => {
      void api.current.read({ deleteId: id, window, selection }).then(value => {
        if (!current) return;
        if (!window) setRange(value.selected ?? undefined);
        setView(value);
      }, failure => { if (current) { setView(undefined); setError(projectError(failure)); } });
    }, window ? 100 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [id, window, selection, retry]);

  function stop() {
    session.stop();
    setSound(undefined);
  }
  async function listen(context: boolean) {
    if (sound) { stop(); return; }
    if (!view) return;
    const chosen = range ?? view.window;
    setError("");
    setSound("loading");
    try {
      access.stopPlayback();
      let start = chosen.start;
      await session.playPages(async audio => {
        const end = Math.min(chosen.end, start + 20 * rate);
        const bytes = await access.listen(id, { start, end }, context, context ? chosen : undefined);
        const buffer = await audio.decodeAudioData(Array.isArray(bytes) ? Uint8Array.from(bytes).buffer : bytes);
        start = end;
        return { buffer, frames: buffer.length, more: end < chosen.end };
      }, () => setSound(undefined), () => setSound("playing"));
    } catch (failure) {
      setSound(undefined);
      setError(projectError(failure));
    }
  }
  if (!view) return error ? <div role="alert">{error} <button onClick={() => setRetry(n => n + 1)}>重试</button></div> :
    <small role="status">正在读取原音…</small>;
  const loading = window && (view.window.start !== window.start || view.window.end !== window.end);
  const { start, end } = window ?? view.window;
  const length = end - start;
  const percent = (frame: number) => Math.min(100, Math.max(0, (frame - start) / length * 100));
  function navigate(from: number, size = length) {
    stop();
    setWindow(audioWindow(from, size, total));
  }
  function zoom(factor: number) {
    const size = Math.min(rate * 10, total, Math.max(rate / 2, Math.round(length * factor)));
    const center = range && range.start < end && range.end > start ?
      (Math.max(start, range.start) + Math.min(end, range.end)) / 2 : (start + end) / 2;
    navigate(center - size / 2, size);
  }
  function at(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.round(start + length * Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
  }
  function begin(event: PointerEvent<HTMLDivElement>) {
    if (busy || loading || event.button !== 0 || !event.isPrimary) return;
    stop();
    const point = at(event);
    const hit = length * 9 / event.currentTarget.getBoundingClientRect().width;
    const anchor = range && Math.abs(range.start - point) < hit ? range.end :
      range && Math.abs(range.end - point) < hit ? range.start : point;
    drag.current = { at: anchor, x: event.clientX, id: event.pointerId, previous: range };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const held = drag.current;
    if (!held || held.id !== event.pointerId || Math.abs(event.clientX - held.x) < 2) return;
    setRange(dragRange(held.at, at(event), total));
  }
  const blocked = loading || draft?.invalid;
  const words = view.words.filter(([a, b]) => !range || (a >= range.start && b <= range.end));
  const outside = range && (range.end <= start || range.start >= end);
  return <fieldset className="deleted-audio" disabled={busy} aria-label="删除的原音">
    <div className="deleted-transport">
      <button type="button" disabled={!start} aria-label="上一段原音" onClick={() => navigate(start - length)}>‹</button>
      <span>{stamp(start)} – {stamp(end)}</span>
      <button type="button" disabled={end >= total} aria-label="下一段原音" onClick={() => navigate(end)}>›</button>
      <button type="button" disabled={length >= Math.min(total, rate * 10)} aria-label="缩小波形" onClick={() => zoom(2)}>−</button>
      <button type="button" disabled={length <= rate / 2} aria-label="放大波形" onClick={() => zoom(.5)}>＋</button>
    </div>
    <div className="deleted-plot" onPointerDown={begin} onPointerMove={move}
      onPointerUp={event => { move(event); drag.current = undefined; }}
      onPointerCancel={() => { setRange(drag.current?.previous); drag.current = undefined; }}>
      {loading ? <small role="status">正在定位原音…</small> :
        <TimelineWaveform levels={view.detail} length={length / rate} active={false} />}
      {range && !outside && <span style={{ left: percent(range.start) + "%", right: (100 - percent(range.end)) + "%" }} />}
    </div>
    {length < total && <input type="range" aria-label="浏览原音" min={0} max={total - length} value={start}
      onChange={event => navigate(Number(event.target.value))} />}
    {range ? <>
      <div className="deleted-transport">
        {(["start", "end"] as const).map(edge => <label key={edge}>{edge === "start" ? "起点" : "终点"}
          <input type="number" step="0.001" min="0" max={total / rate} aria-label={edge === "start" ? "起点秒数" : "终点秒数"}
            value={draft?.edge === edge ? draft.value : Number((range[edge] / rate).toFixed(6))}
            aria-invalid={draft?.edge === edge && draft.invalid}
            onBlur={() => { if (!draft?.invalid) setDraft(undefined); }}
            onChange={event => {
              stop();
              const value = event.currentTarget.value;
              const next = editedRange(range, edge, value, total);
              setDraft({ edge, value, invalid: !next });
              if (next) select(next);
            }} /></label>)}
        <button type="button" onClick={() => { stop(); setRange(undefined); }}>清除</button>
      </div>
      {draft?.invalid && <small role="alert">请填写有效秒数，起点需早于终点。</small>}
      {outside && <button type="button" onClick={() => navigate(range.start)}>回到选区</button>}
    </> : <small>拖选波形可恢复其中一段声音。</small>}
    {!loading && !!view.words.length && <div className="deleted-words">{view.words.map(([a,b,text]) =>
      <button type="button" key={a} aria-pressed={!!range && a >= range.start && b <= range.end}
        onClick={() => { stop(); setRange({ start: a, end: b }); }}>{text}</button>)}</div>}
    {range && !words.length && !outside && <small>选区内没有完整的字幕，可按声音恢复。</small>}
    {error && <small role="alert">{error}</small>}
    <div className="deleted-transport">
      {!range && <button type="button" disabled={loading} onClick={() => { stop(); setRange(view.window); }}>选择当前窗口</button>}
      <button type="button" disabled={blocked} onClick={() => void listen(false)}>{sound ? "停止试听" : range ? "试听选区" : "试听当前窗口"}</button>
      {range && <>
        <button type="button" disabled={blocked || !!sound} onClick={() => void listen(true)}>试听恢复效果</button>
        <button type="button" className="trace-restore" disabled={blocked} onClick={() => { stop(); void apply(() => access.restore(id, range)); }}>恢复选区</button>
      </>}
    </div>
  </fieldset>;
}

// The native renderer clips the last page to the actual restored selection.
// Hold back one lookahead frame on full pages, including exact multiples.
export function previewPage(start: number, total: number, decoded: number) {
  const more = decoded === 20 * rate && start + decoded < total;
  return { start, frames: more ? decoded - 1 : decoded, more };
}

export function RegionAudition({ access, id, ids, total, selection, busy }: {
  access: DeletedAccess; id: string; ids: string[]; total: number; selection?: CutFrames; busy: boolean;
}) {
  const [session] = useState(() => new AudioSession(rate));
  const [playing, setPlaying] = useState(false);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => session.close(), [session]);
  useEffect(() => {
    if (busy) { session.stop(); setPlaying(false); setPaused(false); }
  }, [busy, session]);
  async function page(start: number) {
    try {
      await session.playPages(async audio => {
        const end = Math.min(total, start + 20 * rate);
        const data = await access.listenGroup!(id, ids, { start, end }, selection);
        const buffer = await audio.decodeAudioData(Array.isArray(data) ? Uint8Array.from(data).buffer : data);
        const page = previewPage(start, total, buffer.length);
        start += page.frames;
        return { buffer, ...page };
      }, () => setPlaying(false), () => {});
    } catch (failure) {
      setPlaying(false);
      setError(projectError(failure));
    }
  }
  return <>
    {error && <small role="alert">{error}</small>}
    <button type="button" data-region-audition="" disabled={busy} onClick={() => {
      if (playing) {
        const action = paused ? session.resume() : session.pause();
        setPaused(!paused);
        void action?.catch(failure => {
          session.stop();
          setPlaying(false);
          setPaused(false);
          setError(projectError(failure));
        });
        return;
      }
      setPaused(false);
      access.stopPlayback();
      setPlaying(true);
      setError("");
      void page(0);
    }}>{playing ? paused ? "继续试听" : "暂停试听" : !selection ? "试听原音" : "试听所选"}</button>
  </>;
}
