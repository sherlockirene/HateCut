import { useTranscriptSelectionGuard } from "./useTranscriptSelectionGuard";
import { transcriptSlices } from "./transcriptRange";
import TouchRange from "./TouchRange";
import type { SourceEmotion } from "../../../shared/workspace";
import "../speech/CueAlignment.css";
import type { CueAlignment, CueTarget } from "../speech/cueAlignment";
import type { PendingTextDelete, TextDeleteSlice } from "../../../shared/multitrack";
import type { TranscriptPlaybackKind } from "../../../shared/mainSequence";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TextSelection as Cursor } from "@tiptap/pm/state";
import { EditorContent, useEditor } from "@tiptap/react";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import StarterKit from "@tiptap/starter-kit";
import MoveTraceLink, { findMoveEnd, otherMoveEnd, type MoveEnd } from "../traces/MoveTraceLink";

import { EditTraceDetail } from "../traces/EditTraceReview";
import { CutEndpoint } from "../traces/CutAudioWave";
import type { CutAudioAccess, CutEdge } from "../../../shared/cutAudio";
import { hitsTextSelection } from "../selection/selectionHit";
import { SpeechReviewPopover } from "../speech/SpeechReviewPopover";
import { useNearbyParagraphs } from "./useNearbyParagraphs";
import { TranscriptPositions } from "./transcriptPositions";
import type { ReviewTrace } from "../traces/traceEntries";
import {
  TranscriptPiece, TranscriptProjection, cueAlignmentHighlight, highlights, playbackHighlight,
  projectTranscript, reconcileTranscriptProjection, type ProjectedTranscriptBlock, type TranscriptBlock,
} from "./transcriptProjection";
import { buildTranscriptCueHighlights, buildTranscriptHighlights, buildTranscriptPlaybackHighlight, type TranscriptionGap } from "./transcriptDecorations";

function traceContext(blocks: readonly TranscriptBlock[], id: string, end?: MoveEnd) {
  for (const { pieces } of blocks) {
    if (!pieces) continue;
    const index = pieces.findIndex(piece => piece.traceId === id
      && (end === "origin" ? piece.trace === "move_origin" : piece.trace !== "move_origin"));
    if (index < 0) continue;
    const words = (slice: typeof pieces) => slice.filter(piece => !piece.trace && !piece.removed)
      .map(piece => piece.text).join("");
    const left = Array.from(words(pieces.slice(0, index))).slice(-28).join("");
    const right = Array.from(words(pieces.slice(index + 1))).slice(0, 28).join("");
    return left || right ? `${left} ⟡ ${right}` : "";
  }
  return "";
}

function markerMoveEnd(marker: HTMLElement): MoveEnd | undefined {
  const end = marker.dataset.moveEnd;
  return end === "origin" || end === "destination" ? end : undefined;
}

export type TranscriptDrop = { id?: string; after: boolean; isBlock: boolean };

type Props = {
  blocks: TranscriptBlock[];
  prioritizeViewport?: boolean;
  emotionNotes?: ReadonlyMap<string, SourceEmotion>;
  cueAlignment?: ReadonlyMap<string, CueAlignment>;
  onRetryAlignment?(cues: readonly CueTarget[]): Promise<void>;
  selected: readonly string[];
  partialSlices?: readonly TextDeleteSlice[];
  dragging?: readonly string[];
  dropIndicator: string;
  movable: boolean;
  playbackId?: string;
  playbackKind?: TranscriptPlaybackKind;
  followPlayback?: boolean;
  scrubbing?: boolean;
  onSuspendFollowing: () => void;
  onVisibleText?(id: string): void;
  playing?: boolean;
  timelineSeek?: number;
  onCaret?(id: string, after: boolean): void;
  onTraceOpen?(): void;
  touchTools?: HTMLElement | null;
  onTouchPlay?(id: string): void;
  onPlayAtCaret?(): void;
  onMarkAtCaret?(id: string): void;
  onSelecting?(value: boolean): void;
  onRange: (start: string, end: string, extend: boolean, ranged: boolean, slices?: readonly TextDeleteSlice[], backward?: boolean) => void;
  onChapter: (id: string) => void;
  onParagraphAtCaret?: (id: string, after: boolean) => void;
  headingAnchor?: string;
  headingEditor?: ReactNode;
  transcriptionGaps?: readonly TranscriptionGap[];
  onTranscriptionGap?(id: string): void;
  pendingDeletes?: readonly PendingTextDelete[];
  onCancelDelete?(key: string): void;
  traceReview?: { compact?: boolean; entries: readonly ReviewTrace[]; host: HTMLElement | null;
    request?: { id: string }; onActive(id?: string): void };
  cutAudio?: CutAudioAccess;
  cutRevision?: number;
  onLocateCut?(frame: number): void;
  onRestoreMove?(id: string): Promise<void>;
  onRestoreDelete?(id: string, selection?: { start: number; end: number }): Promise<void>;
  onBlockDrag: (event: DragEvent, id: string, isChapter: boolean) => void;
  onSelectionDrag?(): boolean;
  onSelectionDrop(hit: TranscriptDrop, commit: boolean): void;
  onSelectionDragOutside(): void;
  onDragOver: (event: ReactDragEvent, id: string, after: boolean, isBlock: boolean) => void;
  onDrop: (event: ReactDragEvent, id: string, after: boolean, isBlock: boolean) => void;
  onDragEnd: () => void;
};

function transcriptDropAt(target: Element | null, x: number, y: number): TranscriptDrop | undefined {
  if (!target || target.closest(".selection-dock, [data-edit-trace], .move-connector button, .inline-heading-host")) return;
  if (target.closest("[data-transcript-end-drop]")) return { after: false, isBlock: true };
  const piece = target.closest<HTMLElement>("[data-piece]");
  const block = target.closest<HTMLElement>("[data-anchor]");
  const id = piece?.dataset.piece ?? block?.dataset.anchor;
  if (!id) return;
  const rect = piece && Array.from(piece.getClientRects()).find(({ top, bottom }) => y >= top && y <= bottom);
  return { id, after: Boolean(rect && x > rect.left + rect.width / 2), isBlock: !piece };
}

type SeamFrame = { id: string; left: number; top: number; width: number; height: number };

function measureSeams(root: HTMLElement, nearby?: ReadonlySet<HTMLElement>) {
  const bounds = root.getBoundingClientRect();
  const frames: SeamFrame[] = [];
  for (const mark of nearby ?? root.querySelectorAll<HTMLElement>(".transcript-seam")) {
    const id = mark.dataset.transcriptionReview!;
    for (const rect of mark.getClientRects()) {
      if (!rect.width) continue;
      const last = frames[frames.length - 1];
      const top = rect.top - bounds.top;
      if (last?.id === id && Math.abs(last.top - top) < 2) {
        last.width = Math.max(last.width, rect.right - bounds.left - last.left);
      } else {
        frames.push({ id, left: rect.left - bounds.left, top, width: rect.width, height: rect.height });
      }
    }
  }
  return frames;
}

export default function TranscriptSurface(props: Props) {
  const article = useRef<HTMLElement>(null);
  const pointerDrag = useRef<{ id: number; startX: number; startY: number; x: number; y: number; active: boolean } | undefined>(undefined);
  const suppressMouseUp = useRef(false);
  const seamPress = useRef<{ id: string; x: number; y: number } | undefined>(undefined);
  const [cueTip, setCueTip] = useState<{ id: string; left: number; top: number }>();
  const [retrying, setRetrying] = useState(false);
  const [cueError, setCueError] = useState("");
  const hoverTimeout = useRef<number | undefined>(undefined);
  const tipButton = useRef<HTMLButtonElement>(null);
  const currentCue = cueTip && props.cueAlignment?.get(cueTip.id);
  useEffect(() => () => window.clearTimeout(hoverTimeout.current), []);
  const [caretMenu, setCaretMenu] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [traceTools, setTraceTools] = useState<HTMLDivElement | null>(null);
  const [selectedTrace, setSelectedTrace] = useState<{
    id: string; end?: MoveEnd; line?: number; selection?: { start: number; end: number };
  }>();
  const [cutEndpoint, setCutEndpoint] = useState<{ id: string; anchor: string; edge: CutEdge; revision?: number }>();
  useEffect(() => {
    setCutEndpoint(current => current?.revision === props.cutRevision ? current : undefined);
  }, [props.cutRevision]);
  const traces = props.traceReview?.entries ?? [];
  const traceIndex = traces.findIndex(trace => trace.id === selectedTrace?.id);
  const activeTrace = traces[traceIndex];
  const activeMove = activeTrace?.kind === "move" && selectedTrace ? {
    id: activeTrace.id, end: selectedTrace.end ?? "destination", canRestore: Boolean(activeTrace.canRestore),
  } : undefined;
  const hasMoves = traces.some(trace => trace.kind === "move");

  function markerFor(id: string, end?: MoveEnd) {
    if (end) return findMoveEnd(article.current, id, end);
    const selector = `[data-trace-id="${CSS.escape(id)}"]`;
    return article.current?.querySelector<HTMLElement>(selector + '[data-edit-trace="delete"]')
      ?? findMoveEnd(article.current, id, "destination")
      ?? article.current?.querySelector<HTMLElement>(selector);
  }

  function locateTrace(id: string, end?: MoveEnd) {
    const marker = markerFor(id, end);
    if (!marker) return;
    current.current.onSuspendFollowing();
    current.current.onTraceOpen?.();
    marker.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    (marker.querySelector<HTMLElement>(props.traceReview?.compact ? ".trace-dot" : ".deleted-text-body") ?? marker).focus({ preventScroll: true });
    setCutEndpoint(undefined);
    setSelectedTrace({ id, end: end ?? markerMoveEnd(marker) });
  }

  useEffect(() => {
    props.traceReview?.onActive(activeTrace?.id);
  }, [activeTrace?.id, props.traceReview?.onActive]);

  function commitTraceSelection() {
    const native = window.getSelection();
    if (!editor || !native?.rangeCount || native.isCollapsed) return false;
    const range = native.getRangeAt(0);
    const elementAt = (node: Node) => node instanceof Element ? node : node.parentElement;
    const boundary = (node: Node) => elementAt(node)?.closest<HTMLElement>('[data-edit-trace="delete"]');
    const marker = boundary(range.startContainer) ?? boundary(range.endContainer);
    const id = marker?.dataset.traceId;
    if (!id || !editor.view.dom.contains(range.startContainer) || !editor.view.dom.contains(range.endContainer)) return false;
    return selectTraceRange(id, editor.view.posAtDOM(range.startContainer, range.startOffset),
      editor.view.posAtDOM(range.endContainer, range.endOffset));
  }

  function selectTraceRange(id: string, from: number, to: number) {
    const at = positions.current.getTrace(id);
    if (!editor || !at) return false;
    if (from < at.from || to > at.to || from >= to) return false;
    rememberRange(from, to);
    const text = editor.state.doc.textBetween(from, to);
    if (!text) return false;
    const start = [...editor.state.doc.textBetween(at.from, from)].length;
    const end = start + [...text].length;
    const remembered = selectedTrace?.selection;
    if (selectedTrace?.id === id && remembered?.start === start && remembered.end === end) return true;
    props.onSuspendFollowing();
    setCutEndpoint(undefined);
    props.onTraceOpen?.();
    setSelectedTrace({ id, selection: { start, end } });
    return true;
  }

  function activateTrace(target: EventTarget | null, y?: number) {
    const element = target instanceof Element ? target : null;
    const kept = element?.closest<HTMLElement>("[data-kept-frame]");
    if (kept) {
      props.onLocateCut?.(Number(kept.dataset.keptFrame));
      return true;
    }
    const marker = element?.closest<HTMLElement>("[data-trace-id]");
    const id = marker?.dataset.traceId;
    if (!id || !marker) return false;
    if (commitTraceSelection()) return true;
    if (window.getSelection()?.isCollapsed === false) return true;
    props.onTraceOpen?.();
    const control = element?.closest<HTMLElement>("[data-cut-edge]");
    const edge = control?.dataset.cutEdge;
    const endpoint = control?.dataset.cutTarget;
    if ((edge === "left" || edge === "right") && endpoint && props.cutAudio) {
      setSelectedTrace(undefined);
      setCutEndpoint({ id: endpoint, anchor: id, edge, revision: props.cutRevision });
      return true;
    }
    // Clicks inside the same deleted text, including a tiny miss beside the
    // highlighted run, never convert a remembered selection to whole-trace.
    if (selectedTrace?.id === id && selectedTrace.selection) return true;
    props.onSuspendFollowing();
    setCutEndpoint(undefined);
    const end = markerMoveEnd(marker);
    const line = y === undefined ? undefined : Array.from(marker.getClientRects()).findIndex(rect => y >= rect.top && y <= rect.bottom);
    if (end) marker.focus({ preventScroll: true });
    setSelectedTrace({ id, end, line });
    return true;
  }
  const current = useRef(props);
  current.current = props;
  const hovered = useRef<{ id: string; chapter: boolean } | null>(null);
  const blockNodes = useRef(new Map<string, ProjectedTranscriptBlock>());
  const positions = useRef(new TranscriptPositions());
  const followedSeek = useRef(0);
  const selecting = useRef(false);
  const scrollDestination = useRef<number | undefined>(undefined);
  const headingMount = useMemo(() => {
    if (!props.headingAnchor || typeof document === "undefined") return null;
    const mount = document.createElement("span");
    mount.className = "inline-heading-host";
    return mount;
  }, [props.headingAnchor]);
  const editor = useEditor({
    extensions: [StarterKit, TranscriptPiece, TranscriptProjection],
    immediatelyRender: false,
    editorProps: {
      attributes: { "aria-label": "文稿编辑区", spellcheck: "false" },
      handleTextInput: () => true,
      handlePaste: () => true,
      handleKeyDown(view, event) {
        if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || !current.current.onParagraphAtCaret) return false;
        if (current.current.onCaret && current.current.playbackId && !current.current.selected.length) {
          current.current.onParagraphAtCaret(current.current.playbackId, current.current.playbackKind === "gap");
          return true;
        }
        const { $head } = view.state.selection;
        const before = $head.nodeBefore?.marks.find(({ type, attrs }) => type.name === "sourcePiece" && !attrs.trace)?.attrs.id;
        const after = $head.nodeAfter?.marks.find(({ type, attrs }) => type.name === "sourcePiece" && !attrs.trace)?.attrs.id;
        if (before && before === after) current.current.onParagraphAtCaret(before, true);
        else if (after) current.current.onParagraphAtCaret(after, false);
        else if (before) current.current.onParagraphAtCaret(before, true);
        return Boolean(before || after);
      },
    },
  });
  const rememberRange = useTranscriptSelectionGuard(editor);

  const nearby = useNearbyParagraphs(editor, props.prioritizeViewport);
  useLayoutEffect(() => {
    if (!editor) return;
    const { next, records } = projectTranscript(props.blocks, editor.schema, blockNodes.current);
    blockNodes.current = records;
    const transaction = reconcileTranscriptProjection(editor.state, next, positions.current);
    if (transaction) editor.view.dispatch(transaction);
  }, [editor, props.blocks]);

  const expandedTrace = props.traceReview?.compact ? cutEndpoint?.anchor ?? activeTrace?.id : undefined;
  useLayoutEffect(() => {
    if (!editor) return;
    const traceRange = selectedTrace?.selection && { id: selectedTrace.id, ...selectedTrace.selection };
    const decorations = buildTranscriptHighlights(editor.state.doc, positions.current, { ...props, expandedTrace, selectedTrace: traceRange }, headingMount,
      nearby?.size ? (i) => nearby.has(editor.view.dom.children[i]) : undefined, {
        cancelDelete: (key) => current.current.onCancelDelete?.(key),
        reviewGap: (id) => current.current.onTranscriptionGap?.(id),
      });
    editor.view.dispatch(editor.state.tr.setMeta(highlights, decorations));
  }, [editor, props.blocks, props.selected, props.partialSlices, props.dragging, Boolean(props.onSelectionDrag), props.dropIndicator, props.headingAnchor, headingMount, props.pendingDeletes, props.emotionNotes, props.transcriptionGaps, nearby, selectedTrace, expandedTrace]);

  useEffect(() => {
    if (!editor) return;
    const decorations = buildTranscriptCueHighlights(editor.state.doc, positions.current, props.cueAlignment);
    editor.view.dispatch(editor.state.tr.setMeta(cueAlignmentHighlight, decorations));
  }, [editor, props.blocks, props.cueAlignment]);

  const [seamFrames, setSeamFrames] = useState<SeamFrame[]>([]);
  useEffect(() => {
    const root = article.current;
    if (!root || !editor || !props.transcriptionGaps?.some((gap) => gap.seam)) {
      setSeamFrames([]);
      return;
    }
    // Each timed character can be a separate DOM node. Draw one frame per
    // visual line without adding characters or changing the editor's layout.
    const scroll = root.closest(".editor-manuscript");
    const nearby = scroll && typeof IntersectionObserver === "function" ? new Set<HTMLElement>() : undefined;
    let observer: IntersectionObserver | undefined;
    let frame: number | undefined;
    const measure = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        setSeamFrames(measureSeams(root, nearby));
      });
    };
    const resize = new ResizeObserver(measure);
    resize.observe(root);
    if (scroll && nearby) {
      // Observe individual fragments, not the first anchor: a gap can span
      // paragraphs. No calls to the independent ASR focus/priority callback.
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          const element = entry.target as HTMLElement;
          if (entry.isIntersecting) nearby.add(element);
          else nearby.delete(element);
        }
        measure();
      }, { root: scroll, rootMargin: scroll.clientHeight + "px 0px" });
      for (const mark of root.querySelectorAll(".transcript-seam")) observer.observe(mark);
    }
    measure();
    return () => {
      resize.disconnect();
      observer?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [editor, props.blocks, props.transcriptionGaps, props.headingAnchor]);

  const { playbackId, playbackKind, playing, followPlayback, timelineSeek, scrubbing } = props;
  const beforeScrub = useRef<{ top: number; seek?: number } | undefined>(undefined);
  useLayoutEffect(() => {
    if (!editor) return;
    const tools = props.onCaret && props.onParagraphAtCaret && !playing && !props.selected.length && !selectedTrace && !cutEndpoint;
    const decorations = buildTranscriptPlaybackHighlight(editor.state.doc, positions.current, playbackId, playbackKind,
      tools ? () => setCaretMenu(true) : undefined);
    const tr = editor.state.tr.setMeta(playbackHighlight, decorations);
    const at = playbackId && positions.current.get(playbackId);
    if (at && props.onCaret && !playing && !selecting.current && !props.selected.length && !selectedTrace && !cutEndpoint) {
      const pos = playbackKind === "gap" ? at.to : at.from;
      if (!tr.selection.empty || tr.selection.head !== pos) tr.setSelection(Cursor.create(tr.doc, pos));
    }
    editor.view.dispatch(tr);
  }, [editor, props.blocks, playbackId, playbackKind, playing, props.selected.length, selectedTrace, cutEndpoint]);

  useLayoutEffect(() => {
    if (!editor || selecting.current) return;
    const scroller = editor.view.dom.closest(".editor-manuscript");
    if (!scroller) return;
    if (!scrubbing && beforeScrub.current) {
      const previous = beforeScrub.current;
      beforeScrub.current = undefined;
      if (previous.seek === timelineSeek) {
        scrollDestination.current = previous.top;
        scroller.scrollTop = previous.top;
      }
    }
    if (!followPlayback) return;
    if (scrubbing) beforeScrub.current ??= { top: scroller.scrollTop, seek: timelineSeek };
    const explicit = timelineSeek !== undefined && timelineSeek !== followedSeek.current;
    if (!explicit && !playing && !scrubbing) return;
    const marker = editor.view.dom.querySelector("[data-playhead]");
    if (!marker) return;
    if (explicit) followedSeek.current = timelineSeek;
    const { top, bottom } = scroller.getBoundingClientRect();
    const range = marker.getBoundingClientRect();
    const inset = Math.min(64, (bottom - top) * 0.18);
    if (explicit || range.top < top + inset || range.bottom > bottom - inset) {
      const target = explicit ? (top + bottom) / 2 : top + (bottom - top) * 0.34;
      const next = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + range.top - target));
      scrollDestination.current = next;
      scroller.scrollTo({ top: next, behavior: "instant" });
    }
  }, [editor, props.blocks, playbackId, playing, followPlayback, timelineSeek, scrubbing]);

  useEffect(() => {
    const scroller = editor?.view.dom.closest(".editor-manuscript");
    function onScroll() {
      if (!scroller) return;
      const destination = scrollDestination.current;
      scrollDestination.current = undefined;
      if (destination !== undefined && Math.abs(scroller.scrollTop - destination) <= 1) return;
      if (current.current.playing) current.current.onSuspendFollowing();
    }
    function release() {
      selecting.current = false;
      setDrawing(false);
      current.current.onSelecting?.(false);
    }
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      scroller?.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [editor]);

  useEffect(() => {
    const viewport = editor?.view.dom.closest(".editor-manuscript");
    if (!viewport || !editor) return;
    let timer: number | undefined;
    function update() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (current.current.playing || !current.current.onVisibleText) return;
        const pane = viewport!.getBoundingClientRect();
        const content = editor!.view.dom.getBoundingClientRect();
        const top = Math.max(pane.top, content.top);
        const bottom = Math.min(pane.bottom, content.bottom);
        if (bottom <= top) return;
        const hit = editor!.view.posAtCoords({ left: content.left + 6, top: top + (bottom - top) / 3 });
        if (!hit) return;
        const block = editor!.state.doc.resolve(hit.pos).parent;
        if (block.attrs.anchor) current.current.onVisibleText(block.attrs.anchor);
      }, 150);
    }
    update();
    viewport.addEventListener("scroll", update, { passive: true });
    return () => {
      window.clearTimeout(timer);
      viewport.removeEventListener("scroll", update);
    };
  }, [editor]);

  useEffect(() => {
    if (!headingMount) return;
    const frame = requestAnimationFrame(() => {
      const control = headingMount.querySelector("input") ?? headingMount.querySelector("select");
      control?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [headingMount]);

  useEffect(() => {
    let frame = 0;
    function hitAt(x: number, y: number) {
      const viewport = article.current?.closest(".editor-manuscript");
      const hit = document.elementFromPoint(x, y);
      return viewport?.contains(hit) ? transcriptDropAt(hit, x, y) : undefined;
    }
    function followEdge() {
      const drag = pointerDrag.current;
      const viewport = article.current?.closest(".editor-manuscript");
      if (!drag?.active || !viewport) return;
      const { top, bottom, left, right } = viewport.getBoundingClientRect();
      if (drag.x >= left && drag.x <= right && drag.y >= top && drag.y <= bottom) {
        if (drag.y - top < 40) viewport.scrollTop -= 14;
        else if (bottom - drag.y < 40) viewport.scrollTop += 14;
      }
      const hit = hitAt(drag.x, drag.y);
      if (hit) current.current.onSelectionDrop(hit, false);
      else current.current.onSelectionDragOutside();
      frame = requestAnimationFrame(followEdge);
    }
    function clear(event?: PointerEvent) {
      const drag = pointerDrag.current;
      if (!drag || event && drag.id !== event.pointerId) return;
      pointerDrag.current = undefined;
      cancelAnimationFrame(frame);
      if (!drag.active) return;
      const hit = event?.type === "pointerup" ? hitAt(event.clientX, event.clientY) : undefined;
      if (hit) current.current.onSelectionDrop(hit, true);
      else current.current.onDragEnd();
      suppressMouseUp.current = true;
    }
    function move(event: PointerEvent) {
      const drag = pointerDrag.current;
      if (!drag || drag.id !== event.pointerId) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (drag.active) return;
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 5) return;
      if (!current.current.onSelectionDrag?.()) { clear(); return; }
      drag.active = true;
      selecting.current = false;
      window.getSelection()?.removeAllRanges();
      current.current.onSuspendFollowing();
      frame = requestAnimationFrame(followEdge);
    }
    function cancel(event?: KeyboardEvent) {
      if (!event || event.key === "Escape") clear();
    }
    const blur = () => clear();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", clear);
    window.addEventListener("pointercancel", clear);
    window.addEventListener("keydown", cancel);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", clear);
      window.removeEventListener("pointercancel", clear);
      window.removeEventListener("keydown", cancel);
      window.removeEventListener("blur", blur);
      cancelAnimationFrame(frame);
    };
  }, []);

  function select(event: React.MouseEvent | React.KeyboardEvent) {
    if (!editor) return;
    if (suppressMouseUp.current) { suppressMouseUp.current = false; return; }
    if (commitTraceSelection()) return;
    if (event.target instanceof Element && event.target.closest(".caret-tools, .inline-heading-host, .pending-delete-inline, .trace-detail, .move-connector button")) return;
    const browserSelection = window.getSelection();
    if (browserSelection && !browserSelection.isCollapsed &&
        browserSelection.anchorNode && editor.view.dom.contains(browserSelection.anchorNode) &&
        browserSelection.focusNode && editor.view.dom.contains(browserSelection.focusNode)) {
      const anchor = editor.view.posAtDOM(browserSelection.anchorNode, browserSelection.anchorOffset);
      const head = editor.view.posAtDOM(browserSelection.focusNode, browserSelection.focusOffset);
      const start = Math.min(anchor, head);
      const end = Math.max(anchor, head);
      const slices = transcriptSlices(editor.state.doc, start, end);
      if (slices.length) {
        rememberRange(start, end);
        setSelectedTrace(undefined);
        setCutEndpoint(undefined);
        current.current.onRange(slices[0].id, slices[slices.length - 1].id, event.shiftKey, true, slices, head < anchor);
        return;
      }
    }
    if (!("clientX" in event)) return;
    const node = event.target instanceof Element ? event.target : null;
    if (node?.closest("[data-trace-id], [data-delete-id], [data-move-id]")) return;
    const piece = node?.closest<HTMLElement>("[data-piece]");
    const heading = node?.closest<HTMLElement>("h1[data-anchor], h2[data-anchor], h3[data-anchor]");
    if (piece?.dataset.piece) {
      if (current.current.onCaret && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
        const hit = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
        current.current.onCaret(piece.dataset.piece, positions.current.afterMidpoint(piece.dataset.piece, hit?.pos ?? 0));
        return;
      }
      if (!event.shiftKey && !event.metaKey && !event.ctrlKey && article.current &&
          current.current.selected.includes(piece.dataset.piece) &&
          (node?.closest("[data-selected-id]") || hitsTextSelection(article.current,
            new Set(current.current.selected), event.clientX, event.clientY))) return;
      current.current.onRange(piece.dataset.piece, piece.dataset.piece, event.shiftKey, false);
    }
    else if (heading?.dataset.anchor) current.current.onChapter(heading.dataset.anchor);
  }

  function dragTarget(event: ReactDragEvent, commit: boolean) {
    const hit = transcriptDropAt(event.target instanceof Element ? event.target : null, event.clientX, event.clientY);
    if (!hit?.id) return;
    if (commit) props.onDrop(event, hit.id, hit.after, hit.isBlock);
    else props.onDragOver(event, hit.id, hit.after, hit.isBlock);
  }

  function seamElement(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>(".transcript-seam") : null;
  }

  function openSeam(target: EventTarget | null) {
    const seam = seamElement(target);
    const id = seam?.dataset.transcriptionReview;
    if (!id || !current.current.onTranscriptionGap) return false;
    setCueTip(undefined);
    current.current.onTranscriptionGap(id);
    return true;
  }

  function cueElement(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>("[data-align-cue]") : null;
  }

  function showCue(target: EventTarget | null, pointerY?: number) {
    if (seamElement(target)) return;
    const element = cueElement(target);
    if (!element?.dataset.alignCue || !article.current) return;
    window.clearTimeout(hoverTimeout.current);
    if (cueTip?.id === element.dataset.alignCue) return;
    const root = article.current.getBoundingClientRect();
    const box = Array.from(element.getClientRects()).find((rect) =>
      pointerY !== undefined && pointerY >= rect.top && pointerY <= rect.bottom) ?? element.getBoundingClientRect();
    setCueError("");
    setCueTip({ id: element.dataset.alignCue, left: Math.max(0, Math.min(box.left - root.left, root.width - 265)),
      top: box.bottom - root.top + 4 });
  }

  function closeCueSoon(target: EventTarget | null) {
    if (target instanceof Element && target.closest(".cue-alignment-tip")) return;
    window.clearTimeout(hoverTimeout.current);
    hoverTimeout.current = window.setTimeout(() => setCueTip(undefined), 180);
  }

  async function retryCue(cue: CueTarget) {
    if (retrying) return;
    setRetrying(true);
    setCueError("");
    try {
      await props.onRetryAlignment?.([cue]);
      setCueTip(undefined);
    } catch (failure) {
      setCueError(failure && typeof failure === "object" && "message" in failure ? String(failure.message) : "暂时无法重试，请再试一次。");
    } finally {
      setRetrying(false);
    }
  }

  const traceRequest = props.traceReview?.request;
  useEffect(() => {
    if (!traceRequest) return;
    const frame = requestAnimationFrame(() => locateTrace(traceRequest.id));
    return () => cancelAnimationFrame(frame);
  }, [traceRequest, editor]);

  const traceId = activeTrace?.id;
  const traceEnd = selectedTrace?.end;
  const dockDeletion = Boolean(props.onTouchPlay && props.traceReview?.compact && activeTrace?.kind === "delete");
  useLayoutEffect(() => {
    if (!dockDeletion || !traceId || selectedTrace?.selection) return;
    const raf = requestAnimationFrame(() => {
      const node = markerFor(traceId);
      const pane = node?.closest(".editor-manuscript");
      const panel = pane?.closest("[data-touch-editor]")?.querySelector("[data-trace-dock]");
      if (!node || !pane || !panel) return;
      const top = pane.querySelector(".manuscript-chrome")?.getBoundingClientRect().bottom ?? pane.getBoundingClientRect().top;
      const bottom = panel.getBoundingClientRect().top - 12;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > bottom || rect.top < top) {
        pane.scrollTop += rect.top < top ? rect.top - top - 8 : Math.min(rect.top - top - 8, rect.bottom - bottom);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [dockDeletion, traceId, selectedTrace?.selection]);
  const context = useMemo(() => traceId && traceContext(props.blocks, traceId, traceEnd),
    [props.blocks, traceId, traceEnd]);
  useEffect(() => { setCaretMenu(false); }, [playbackId, playing, selectedTrace, cutEndpoint, props.selected.length]);
  const closeTrace = () => setSelectedTrace(undefined);
  const restoreTrace = selectedTrace && activeTrace?.canRestore
    ? activeTrace.kind === "move" && props.onRestoreMove
      ? () => props.onRestoreMove!(selectedTrace.id)
      : activeTrace.kind !== "move" && props.onRestoreDelete
        ? () => props.onRestoreDelete!(selectedTrace.id, selectedTrace.selection)
        : undefined : undefined;

  const manuscript = (
    <article data-compact-traces={props.traceReview?.compact ? "" : undefined} ref={article} className={`article transcript-surface${props.onCaret && playbackId ? " has-editor-caret" : ""}${props.prioritizeViewport ? " live-viewport" : ""}${hasMoves ? " has-move-traces" : ""}${props.cutAudio ? " has-cut-edges" : ""}`}
      data-touch-select={props.onTouchPlay ? "" : undefined} aria-label="逐字稿" onMouseUp={select}
      onKeyUp={event => {
        if (event.shiftKey || event.key === "Shift") {
          if (commitTraceSelection()) return;
          if (event.key.startsWith("Arrow") || event.key === "Shift") select(event);
        } else if (editor && event.key.startsWith("Arrow") && props.onCaret) {
          const { $head } = editor.state.selection;
          const id = $head.nodeAfter?.marks.find(m => m.type.name === "sourcePiece" && !m.attrs.trace)?.attrs.id
            ?? $head.nodeBefore?.marks.find(m => m.type.name === "sourcePiece" && !m.attrs.trace)?.attrs.id;
          if (id) props.onCaret(id, positions.current.afterMidpoint(id, $head.pos));
        }
      }}
      onPointerUpCapture={(event) => {
        const press = seamPress.current;
        seamPress.current = undefined;
        if (!press || event.shiftKey || suppressMouseUp.current || event.button !== 0) return;
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 3) return;
        if (seamElement(event.target)?.dataset.transcriptionReview === press.id) {
          suppressMouseUp.current = openSeam(event.target);
        }
      }}
      onPointerMoveCapture={event => {
        if (selecting.current && event.buttons === 1 && !drawing && !pointerDrag.current) {
          setDrawing(true);
          props.onSelecting?.(true);
        }
      }}
      onPointerOver={(event) => { if (!event.buttons) showCue(event.target, event.clientY); }}
      onPointerOut={(event) => {
        const cue = cueElement(event.target);
        if (cue && cueElement(event.relatedTarget) !== cue) closeCueSoon(event.relatedTarget);
      }}
      onFocus={(event) => showCue(event.target)}
      onBlur={(event) => { if (cueElement(event.target)) closeCueSoon(event.relatedTarget); }}
      onClick={(event) => {
        if (event.detail === 0 && openSeam(event.target)) {
          event.preventDefault();
          return;
        }
        if (activateTrace(event.target, event.clientY)) event.preventDefault();
      }}
      onContextMenu={event => { if (activateTrace(event.target, event.clientY)) event.preventDefault(); }}
      onKeyDownCapture={event => {
        if (event.target instanceof Element && event.target.closest("[data-cut-edge],[data-kept-frame]")) return;
        if ((event.key === "Enter" || event.key === " ") && (openSeam(event.target) || activateTrace(event.target))) {
          event.preventDefault();
          event.stopPropagation();
        } else if (event.key === "Escape" && cueTip) {
          setCueTip(undefined);
          event.stopPropagation();
        } else if (event.key === "Enter" && cueElement(event.target) && tipButton.current) {
          event.preventDefault();
          event.stopPropagation();
          tipButton.current.focus();
        }
      }}
      onPointerDownCapture={(event) => {
        if (props.onTouchPlay && event.pointerType === "touch" && event.target instanceof Element && event.target.closest(".ProseMirror") && !event.target.closest("button, input, textarea, select")) {
          suppressMouseUp.current = true;
          return;
        }
        suppressMouseUp.current = false;
        if (event.button !== 0) return;
        selecting.current = true;
        const id = seamElement(event.target)?.dataset.transcriptionReview;
        seamPress.current = id && !event.shiftKey ? { id, x: event.clientX, y: event.clientY } : undefined;
        const target = event.target instanceof Element && event.target.closest("[data-drag-piece]");
        if (!target || !props.onSelectionDrag || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        pointerDrag.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY,
          x: event.clientX, y: event.clientY, active: false };
      }} onDragEnd={props.onDragEnd}
      onDragOverCapture={(event) => dragTarget(event, false)} onDropCapture={(event) => dragTarget(event, true)}>
      <EditorContent editor={editor} />
      {seamFrames.map(({ id, ...style }, index) =>
        <span key={id + ":" + index} className="transcript-seam-frame" aria-hidden="true" style={style} />)}
      {!drawing && !caretMenu && !activeTrace && !cutEndpoint && !props.selected.length && cueTip && currentCue && <div className="cue-alignment-tip" style={{ left: cueTip.left, top: cueTip.top }}
        onPointerEnter={() => window.clearTimeout(hoverTimeout.current)}
        onPointerLeave={(event) => closeCueSoon(event.relatedTarget)}
        onBlur={(event) => closeCueSoon(event.relatedTarget)}
        onMouseUp={(event) => event.stopPropagation()}>
        <p role="status">{currentCue.reason}</p>
        {currentCue.state !== "aligning" && props.onRetryAlignment && <button ref={tipButton} type="button"
          disabled={retrying} onClick={() => void retryCue(currentCue)}>
          {retrying ? "正在排队…" : currentCue.state === "review" ? "重试对齐" : "对齐这句"}
        </button>}
        {cueError && <p role="alert">{cueError}</p>}
      </div>}
      {activeMove && <MoveTraceLink key={`trace-link:${activeMove.id}`} article={article} active={activeMove}
        documentVersion={props.blocks} onJump={(end) => locateTrace(activeMove.id, end)} />}
      {headingMount && createPortal(props.headingEditor, headingMount)}
      {editor && props.movable && (
        <DragHandle editor={editor} className="tiptap-drag-handle" computePositionConfig={{ placement: "left-start" }}
          onNodeChange={({ node }) => {
            hovered.current = node?.attrs.anchor ? { id: node.attrs.anchor, chapter: node.type.name === "heading" } : null;
          }}
          onElementDragStart={(event) => {
            const target = hovered.current;
            if (target) current.current.onBlockDrag(event, target.id, target.chapter);
          }}
          onElementDragEnd={() => current.current.onDragEnd()}>
          <span className="grip" aria-label="拖动当前文字块" title="拖动这一章或段">⠿</span>
        </DragHandle>
      )}
    </article>
  );

  // Portal events follow the React tree. Keep panel gestures outside the
  // article's selection handlers so dragging never unmounts the active panel.
  return (
    <>
      {manuscript}
      {editor && props.onTouchPlay && <TouchRange editor={editor} positions={positions.current} selected={props.selected}
        partial={props.partialSlices} tools={selectedTrace?.selection ? traceTools : props.touchTools ?? null}
        trace={selectedTrace?.selection && activeTrace ? { id: activeTrace.id, ...selectedTrace.selection } : undefined}
        selectTrace={selectTraceRange}
        tap={id => {
          setSelectedTrace(undefined);
          setCutEndpoint(undefined);
          props.onTouchPlay?.(id);
        }}
        change={slices => {
          if (!slices.length) return;
          setSelectedTrace(undefined);
          setCutEndpoint(undefined);
          props.onSuspendFollowing();
          props.onRange(slices[0].id, slices[slices.length - 1].id, false, true, slices);
        }} />}
      {caretMenu && !drawing && !selectedTrace && !cutEndpoint && playbackId && props.traceReview?.host &&
        <SpeechReviewPopover host={props.traceReview.host} label="光标操作" close={() => setCaretMenu(false)}
          anchor={() => article.current?.querySelector(".caret-tools") ?? null}>
          <div className="selection-toolbar">
            <button onClick={() => { setCaretMenu(false); props.onParagraphAtCaret?.(playbackId, false); }}>分段</button>
            {props.onMarkAtCaret && <button onClick={() => { setCaretMenu(false); props.onMarkAtCaret?.(playbackId); }}>加标记</button>}
            <button onClick={() => { setCaretMenu(false); props.onPlayAtCaret?.(); }}>从这里播放</button>
          </div>
        </SpeechReviewPopover>}
      {!drawing && selectedTrace && activeTrace && props.traceReview?.host &&
        <SpeechReviewPopover key={`trace-detail:${activeTrace.id}:${selectedTrace.end ?? ""}:${selectedTrace.selection ? "selection" : "whole"}`}
          host={props.traceReview.host} anchorLine={selectedTrace.line} docked={dockDeletion || Boolean(props.onTouchPlay && selectedTrace.selection)}
          label={selectedTrace.selection ? "删痕选区操作" : "剪辑痕迹详情"} related="[data-trace-id],.trace-entry,.move-connector-edge,.range-handle"
          anchor={() => (selectedTrace.selection ? article.current?.querySelector<HTMLElement>(
            '[data-trace-selection="' + CSS.escape(activeTrace.id) + '"]') : undefined) ??
            markerFor(activeTrace.id, selectedTrace.end) ?? null} close={closeTrace}>
          {props.onTouchPlay && selectedTrace.selection && <div ref={setTraceTools} className="trace-touch-tools">
            <button type="button" className="close-selection" aria-label="取消删痕选区" onClick={closeTrace}>✕</button>
          </div>}
          <EditTraceDetail key={selectedTrace.selection ? selectedTrace.selection.start + ":" + selectedTrace.selection.end : "full"}
            trace={activeTrace} context={context || undefined} audio={props.cutAudio?.deleted} textRange={selectedTrace.selection}
            previous={traces[traceIndex - 1] && (() => locateTrace(traces[traceIndex - 1].id))}
            next={traces[traceIndex + 1] && (() => locateTrace(traces[traceIndex + 1].id))}
            peer={activeMove && activeTrace.fromFrame !== undefined ? {
              label: activeMove.end === "origin" ? "跳到新位置" : "跳到原位",
              jump: () => locateTrace(activeMove.id, otherMoveEnd(activeMove.end)),
            } : undefined}
            adjust={!selectedTrace.selection && activeTrace.cutJoin && props.cutAudio ? edge => {
              const id = activeTrace.cutJoin?.[edge];
              if (!id) return;
              setSelectedTrace(undefined);
              setCutEndpoint({ id, anchor: activeTrace.id, edge, revision: props.cutRevision });
            } : undefined}
            locateCut={props.onLocateCut ? () => props.onLocateCut!(activeTrace.frame) : undefined}
            close={closeTrace} restore={restoreTrace} selection={Boolean(selectedTrace.selection)} />
        </SpeechReviewPopover>}
      {!drawing && cutEndpoint && cutEndpoint.revision === props.cutRevision && props.cutAudio && props.traceReview?.host && <SpeechReviewPopover
        key={cutEndpoint.id + ":" + cutEndpoint.edge} host={props.traceReview.host} label="微调剪口"
        anchor={() => markerFor(cutEndpoint.anchor)?.querySelector<HTMLElement>(
          '[data-cut-edge="' + cutEndpoint.edge + '"]') ?? markerFor(cutEndpoint.anchor) ?? null}
        close={() => setCutEndpoint(undefined)}>
        <CutEndpoint access={props.cutAudio} deleteId={cutEndpoint.id} edge={cutEndpoint.edge}
          close={() => setCutEndpoint(undefined)} />
      </SpeechReviewPopover>}
    </>
  );
}
