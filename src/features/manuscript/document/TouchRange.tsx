import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/react";
import type { TextDeleteSlice } from "../../../shared/multitrack";
import type { TranscriptPositions } from "./transcriptPositions";
import { boundaries, nextBoundary, transcriptSlices } from "./transcriptRange";
import "./TouchRange.css";

type Side = "start" | "end";
type Point = { x: number; y: number };
type Props = {
  editor: Editor;
  positions: TranscriptPositions;
  selected: readonly string[];
  partial?: readonly TextDeleteSlice[];
  tools: HTMLElement | null;
  trace?: { id: string; start: number; end: number };
  selectTrace(id: string, from: number, to: number): void;
  tap(id: string): void;
  change(slices: TextDeleteSlice[]): void;
};

function character(editor: Editor, from: number, to: number, x: number, y: number) {
  const steps = boundaries(editor.state.doc.textBetween(from, to));
  const hit = editor.view.posAtCoords({ left: x, top: y })?.pos ?? from;
  let index = steps.findIndex(offset => from + offset >= hit);
  if (index < 0) index = steps.length - 1;
  const edge = editor.view.coordsAtPos(from + steps[index]);
  if (index && (index === steps.length - 1 || edge.left > x || edge.top > y)) index--;
  return { start: from + steps[index], end: from + steps[index + 1] };
}

function RangeLoupe({ editor, side, start, end, finger }: {
  editor: Editor; side: Side; start: number; end: number; finger: Point;
}) {
  const doc = editor.state.doc;
  if (editor.isDestroyed || end > doc.content.size) return null;
  const pos = side === "start" ? start : end;
  const at = doc.resolve(pos);
  const edge = editor.view.coordsAtPos(pos, side === "start" ? 1 : -1);
  const left = doc.textBetween(Math.max(at.start(), pos - 48), pos);
  const right = doc.textBetween(pos, Math.min(at.end(), pos + 48));
  const before = boundaries(left);
  const prefix = left.slice(before[Math.max(0, before.length - 5)]);
  const suffix = right.slice(0, boundaries(right)[4]);
  const splitLeft = Math.max(0, prefix.length - (pos - start));
  const splitRight = end - pos;
  const x = Math.max(88, Math.min(window.innerWidth - 88, edge.left));
  const above = Math.min(finger.y - 96, edge.top - 68);
  const y = above >= 8 ? above : Math.min(window.innerHeight - 68, Math.max(finger.y + 42, edge.bottom + 12));
  return createPortal(<div aria-hidden="true" className="range-loupe" data-side={side} style={{ left: x, top: y }}>
    <span>{prefix.slice(0, splitLeft)}<mark>{prefix.slice(splitLeft)}</mark></span>
    <i />
    <span><mark>{suffix.slice(0, splitRight)}</mark>{suffix.slice(splitRight)}</span>
  </div>, document.body);
}

export default function TouchRange(props: Props) {
  const { editor, positions, selected, partial, tools, trace } = props;
  const latest = useRef(props);
  latest.current = props;
  const [handles, setHandles] = useState<Partial<Record<Side, Point>>>({});
  const [loupe, setLoupe] = useState<{ side: Side; finger: Point }>();
  const drag = useRef<{ side: Side; point: Point; offset: Point; pointer: number; frame: number } | undefined>(undefined);
  function endDrag() {
    if (!drag.current) return;
    cancelAnimationFrame(drag.current.frame);
    setLoupe(undefined);
    drag.current = undefined;
  }
  const first = positions.get(selected[0]);
  const last = positions.get(selected[selected.length - 1]);
  const span = trace && positions.getTrace(trace.id);
  const region = span && span.to <= editor.state.doc.content.size ? span : undefined;
  const text = region ? editor.state.doc.textBetween(region.from, region.to) : "";
  const tracePoint = (offset: number) => region!.from + Array.from(text).slice(0, offset).join("").length;
  const start = region && trace ? tracePoint(trace.start) : first && first.from + (partial?.find(s => s.id === selected[0])?.from ?? 0);
  const end = region && trace ? tracePoint(trace.end) : last && last.from + (partial?.find(s => s.id === selected[selected.length - 1])?.to ?? last.to - last.from);
  const range = useRef({ start, end });
  range.current = { start, end };

  useEffect(() => {
    const root = editor.view.dom;
    const scrollPane = root.closest(".editor-manuscript");
    const mode = root.inputMode;
    root.inputMode = "none";
    const coarse = window.matchMedia("(pointer: coarse)");
    const editable = editor.isEditable;
    function syncEditing() {
      if (!editor.isDestroyed) editor.setEditable(editable && !coarse.matches, false);
    }
    syncEditing();
    coarse.addEventListener("change", syncEditing);
    let press: { id: number; x: number; y: number; word: string; deleted: boolean; direct: boolean; time: number; held: boolean } | undefined;
    let timer: number;
    function cancel() { clearTimeout(timer); press = undefined; }
    function release(event: PointerEvent) {
      if (drag.current?.pointer === event.pointerId) endDrag();
    }
    function interrupt() { cancel(); endDrag(); }
    function down(event: PointerEvent) {
      cancel();
      if (!event.isPrimary || event.pointerType !== "touch") return;
      if (!(event.target instanceof Element) || event.target.closest("button")) return;
      const direct = event.target.closest<HTMLElement>('[data-piece], [data-edit-trace="delete"] del');
      // A line box or a mark margin has no piece. Probe nearby glyphs only
      // for a hold. A tap in blank space must never play a neighbouring word.
      let target = direct;
      if (!target && !event.target.closest("[data-edit-trace], input, a, select, textarea")) {
        for (const d of [2, 4, 6, 8, 10, 12]) {
          for (const [dx, dy] of [[-d, 0], [d, 0], [0, -d], [0, d]]) {
            const el = document.elementFromPoint(event.clientX + dx, event.clientY + dy);
            if (!el || !root.contains(el) || el.closest("button")) continue;
            target = el.closest<HTMLElement>('[data-piece], [data-edit-trace="delete"] del');
            if (target) break;
          }
          if (target) break;
        }
      }
      if (!target) return;
      const marker = target.closest<HTMLElement>('[data-edit-trace="delete"]');
      const deleted = Boolean(marker);
      const word = marker?.dataset.traceId ?? target.dataset.piece;
      if (!word || !(deleted ? positions.getTrace(word) : positions.has(word))) return;
      event.preventDefault();
      const item = press = { id: event.pointerId, x: event.clientX, y: event.clientY, word, deleted, direct: Boolean(direct), time: event.timeStamp, held: false };
      const doc = editor.state.doc;
      timer = window.setTimeout(() => {
        const span = deleted ? positions.getTrace(word) : positions.get(word);
        if (!span || editor.state.doc !== doc || !press) return cancel();
        press.held = true;
        const hit = character(editor, span.from, span.to, item.x, item.y);
        if (deleted) latest.current.selectTrace(word, hit.start, hit.end);
        else latest.current.change(transcriptSlices(doc, hit.start, hit.end));
      }, 340);
    }
    function move(event: PointerEvent) {
      if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 12) cancel();
    }
    function up(event: PointerEvent) {
      if (press?.id !== event.pointerId) return;
      const item = press;
      cancel();
      // A late timer or a hesitant release must never turn a hold into playback.
      if (item.direct && !item.deleted && !item.held && event.timeStamp - item.time < 220 &&
          Math.hypot(event.clientX - item.x, event.clientY - item.y) <= 10 &&
          positions.has(item.word)) latest.current.tap(item.word);
    }
    function menu(event: Event) {
      if (event.target instanceof Element && !event.target.closest("button, input, textarea, select")) event.preventDefault();
    }
    root.addEventListener("pointerdown", down, true);
    root.addEventListener("contextmenu", menu);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    window.addEventListener("blur", interrupt);
    document.addEventListener("visibilitychange", interrupt);
    scrollPane?.addEventListener("scroll", cancel);
    return () => {
      cancel();
      coarse.removeEventListener("change", syncEditing);
      if (!editor.isDestroyed && editor.isEditable !== editable) editor.setEditable(editable, false);
      root.inputMode = mode;
      root.removeEventListener("pointerdown", down, true);
      root.removeEventListener("contextmenu", menu);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      window.removeEventListener("blur", interrupt);
      document.removeEventListener("visibilitychange", interrupt);
      scrollPane?.removeEventListener("scroll", cancel);
      endDrag();
    };
  }, [editor, positions]);

  const active = start !== undefined && end !== undefined;
  useLayoutEffect(() => {
    const dock = tools?.closest<HTMLElement>(".selection-dock, .speech-review-popover");
    const workspace = editor.view.dom.closest<HTMLElement>("[data-touch-editor]");
    const pane = editor.view.dom.closest(".editor-manuscript");
    if (!active || !dock || !workspace || !pane || dock.matches(".selection-dock:not([data-selection-active])")) return;
    const reserve = () => workspace.style.setProperty("--touch-dock", Math.ceil(dock.getBoundingClientRect().height) + "px");
    const observer = new ResizeObserver(reserve);
    observer.observe(dock);
    workspace.setAttribute("data-touch-dock", "");
    reserve();
    // Reveal a new selection once. Subsequent manual scrolls must remain free.
    const anchor = pane.querySelector("[data-selected-id], [data-trace-selection]")?.getBoundingClientRect();
    if (anchor) pane.scrollTop += Math.max(0, anchor.bottom + 40 - pane.getBoundingClientRect().bottom);
    return () => {
      observer.disconnect();
      workspace.removeAttribute("data-touch-dock");
      workspace.style.removeProperty("--touch-dock");
    };
  }, [editor, tools, active]);

  useLayoutEffect(() => {
    const pane = editor.view.dom.closest(".editor-manuscript");
    if (start === undefined || end === undefined || !pane || !tools) return;
    function measure() {
      if (editor.isDestroyed || start === undefined || end === undefined || end > editor.state.doc.content.size) return;
      const bounds = pane!.getBoundingClientRect();
      const a = editor.view.coordsAtPos(start, 1);
      const b = editor.view.coordsAtPos(end, -1);
      const header = pane!.querySelector(".manuscript-chrome")?.getBoundingClientRect().bottom ?? bounds.top;
      const visible = (y: number) => y >= header && y <= bounds.bottom;
      setHandles({ start: visible(a.top) ? { x: a.left, y: a.top } : undefined,
        end: visible(b.bottom) ? { x: b.right, y: b.bottom } : undefined });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(editor.view.dom);
    pane.addEventListener("scroll", measure);
    measure();
    return () => { observer.disconnect(); pane.removeEventListener("scroll", measure); };
  }, [editor, start, end, tools]);

  useEffect(() => {
    if (!tools || start === undefined || end === undefined) endDrag();
  }, [start, end, tools]);

  if (!tools || start === undefined || end === undefined) return null;
  function adjust(side: Side, value: number) {
    const { start, end } = range.current;
    if (start === undefined || end === undefined || value === range.current[side]) return;
    const left = side === "start" ? value : start;
    const right = side === "end" ? value : end;
    if (left >= right) return;
    if (trace) {
      if (region && left >= region.from && right <= region.to) latest.current.selectTrace(trace.id, left, right);
    } else latest.current.change(transcriptSlices(editor.state.doc, left, right));
  }
  function step(pos: number, direction: number) {
    if (!region) return nextBoundary(editor.state.doc, pos, direction);
    const stops = boundaries(text);
    const index = stops.indexOf(pos - region.from);
    return index < 0 ? pos : region.from + (stops[index + direction] ?? stops[index]);
  }
  function follow() {
    const current = drag.current;
    const pane = editor.view.dom.closest(".editor-manuscript");
    if (!current || !pane) return;
    const box = pane.getBoundingClientRect();
    const { x, y } = current.point;
    const header = pane.querySelector(".manuscript-chrome")?.getBoundingClientRect().bottom ?? box.top;
    const bottom = Math.min(box.bottom, tools?.closest(".selection-dock, .speech-review-popover")?.getBoundingClientRect().top ?? box.bottom);
    const scroll = pane.scrollTop;
    if (y < header + 28) pane.scrollTop -= 7;
    else if (y > bottom - 28) pane.scrollTop += 7;
    const top = Math.min(bottom - 4, Math.max(header + 4, y));
    // The finger can travel in the line spacing or past the end of a short line.
    const hit = editor.view.posAtCoords({ left: x, top });
    const resolved = hit && editor.state.doc.resolve(hit.pos);
    const near = current.side === "start" ? resolved?.nodeAfter : resolved?.nodeBefore;
    const id = near?.marks.find(m => m.type.name === "sourcePiece" && !m.attrs.trace)?.attrs.id
      ?? document.elementsFromPoint(x, top).find(el => el.hasAttribute("data-piece"))?.getAttribute("data-piece");
    const span = region ?? (id && positions.get(id));
    if (span && hit && span.to <= editor.state.doc.content.size) {
      const steps = boundaries(editor.state.doc.textBetween(span.from, span.to));
      const nearest = steps.reduce((best, n) =>
        Math.abs(span.from + n - hit.pos) < Math.abs(span.from + best - hit.pos) ? n : best);
      adjust(current.side, span.from + nearest);
    }
    // Only edge scrolling needs another frame. Process each move immediately
    // so a fast release cannot cancel the final position.
    if (drag.current === current) current.frame = scroll !== pane.scrollTop ? requestAnimationFrame(follow) : 0;
  }
  const sides = ["start", "end"] as const;
  return <>
    {loupe && <RangeLoupe editor={editor} start={start} end={end} {...loupe} />}
    {createPortal(<div className="range-steps">
      {sides.map(side => {
        const label = side === "start" ? "起点" : "终点";
        const pos = side === "start" ? start : end;
        return <div key={side}><span>{label}</span>{[-1, 1].map(dir =>
          <button key={dir} type="button" aria-label={label + (dir < 0 ? "前移一字" : "后移一字")}
            onClick={() => adjust(side, step(pos, dir))}>{dir < 0 ? "−" : "+"}</button>)}</div>;
      })}
    </div>, tools)}
    {sides.map(side => {
      const point = handles[side];
      if (!point && drag.current?.side !== side) return null;
      return <button key={side} type="button" aria-label={side === "start" ? "拖动选区起点" : "拖动选区终点"}
        className={"range-handle " + side} style={{ left: point?.x, top: point?.y }}
        onPointerDown={event => {
          if (!point || !event.isPrimary) return;
          endDrag();
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          const edge = editor.view.coordsAtPos(side === "start" ? start : end, side === "start" ? 1 : -1);
          const offset = { x: point.x - event.clientX, y: (edge.top + edge.bottom) / 2 - event.clientY };
          setLoupe({ side, finger: { x: event.clientX, y: event.clientY } });
          drag.current = { side, pointer: event.pointerId, point, offset, frame: 0 };
        }}
        onPointerMove={event => {
          const current = drag.current;
          if (!current || current.side !== side || event.pointerId !== current.pointer) return;
          setLoupe({ side, finger: { x: event.clientX, y: event.clientY } });
          current.point = { x: event.clientX + current.offset.x, y: event.clientY + current.offset.y };
          cancelAnimationFrame(current.frame);
          follow();
        }}
        onLostPointerCapture={event => {
          if (event.pointerId !== drag.current?.pointer) return;
          endDrag();
        }} />;
    })}
  </>;
}
