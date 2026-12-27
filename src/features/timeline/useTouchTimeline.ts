import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { timeAtPointer, zoomAround } from "./timelineGestures";

type Point = { x: number; y: number };
type WindowSize = { scale: number; scroll: number };

export function useTouchTimeline(viewport: RefObject<HTMLDivElement | null>, enabled: boolean,
  expanded: boolean, duration: number, read: () => WindowSize, apply: (next: WindowSize) => void,
  preview: (seconds?: number) => void, seek: (seconds: number) => void) {
  const current = useEffectEvent(read);
  const update = useEffectEvent(apply);
  const commit = useEffectEvent(seek);
  const browsing = useRef(false);
  useEffect(() => {
    if (!viewport.current || !enabled || !duration) return;
    const view = viewport.current;
    const scroller = expanded ? view.closest<HTMLElement>(".editor-timeline-scroll") : null;
    let scrollTop = 0;
    let axis: "vertical" | "horizontal" | undefined;
    function pinRuler() {
      scroller?.style.setProperty("--track-offset", scroller.scrollTop + "px");
    }
    scroller?.addEventListener("scroll", pinRuler, { passive: true });
    pinRuler();
    const points = new Map<number, Point>();
    let action: "seek" | "tap" | "pan" | "pinch" | "ignore" = "ignore";
    let origin: Point;
    let start: WindowSize;
    let distance = 0;
    function at(x: number) {
      const { scroll, scale } = current();
      return timeAtPointer(x, { left: view.getBoundingClientRect().left - scroll, width: view.clientWidth * scale }, duration);
    }
    function down(event: PointerEvent) {
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      event.preventDefault();
      event.stopPropagation();
      view.setPointerCapture(event.pointerId);
      points.set(event.pointerId, { x: event.clientX, y: event.clientY });
      browsing.current = true;
      start = current();
      if (points.size === 1) {
        axis = undefined;
        scrollTop = scroller?.scrollTop ?? 0;
        origin = { x: event.clientX, y: event.clientY };
        action = event.target.closest(".track-ruler") ? "seek" : expanded ? "pan" : "tap";
        if (action === "seek") preview(at(origin.x));
      } else {
        preview(undefined);
        const [a, b] = points.values();
        origin = { x: (a.x + b.x) / 2, y: 0 };
        distance = Math.max(4, Math.hypot(a.x - b.x, a.y - b.y));
        action = points.size === 2 ? "pinch" : "ignore";
      }
    }
    function move(event: PointerEvent) {
      if (!points.has(event.pointerId)) return;
      points.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const width = view.clientWidth;
      if (action === "seek") preview(at(event.clientX));
      if (action === "tap" && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 6) action = "pan";
      if (action === "pan") {
        const dx = origin.x - event.clientX;
        const dy = origin.y - event.clientY;
        if (!axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 5) axis = Math.abs(dy) > Math.abs(dx) ? "vertical" : "horizontal";
        if (axis === "vertical" && scroller) scroller.scrollTop = scrollTop + dy;
        if (axis === "horizontal") view.scrollLeft = start.scroll + dx;
      }
      if (action === "pinch") {
        const [a, b] = points.values();
        const factor = Math.hypot(a.x - b.x, a.y - b.y) / distance;
        const anchor = origin.x - view.getBoundingClientRect().left;
        const { scale } = zoomAround(start.scale, factor, width, start.scroll, anchor);
        const scroll = (start.scroll + anchor) * scale / start.scale - ((a.x + b.x) / 2 - view.getBoundingClientRect().left);
        update({ scale, scroll: Math.max(0, Math.min(width * (scale - 1), scroll)) });
      }
    }
    function finish(event: PointerEvent) {
      if (!points.delete(event.pointerId)) return;
      const locate = action === "seek" || action === "tap" && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) <= 6;
      action = "ignore";
      browsing.current = points.size > 0;
      preview(undefined);
      if (locate && event.type === "pointerup") commit(at(event.clientX));
    }
    function reset() {
      points.clear();
      browsing.current = false;
      preview(undefined);
    }
    view.addEventListener("pointerdown", down, true);
    view.addEventListener("pointermove", move);
    view.addEventListener("pointerup", finish);
    view.addEventListener("pointercancel", finish);
    view.addEventListener("lostpointercapture", finish);
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {
      reset();
      scroller?.removeEventListener("scroll", pinRuler);
      scroller?.style.removeProperty("--track-offset");
      view.removeEventListener("pointerdown", down, true);
      view.removeEventListener("pointermove", move);
      view.removeEventListener("pointerup", finish);
      view.removeEventListener("pointercancel", finish);
      view.removeEventListener("lostpointercapture", finish);
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [viewport, enabled, expanded, duration, preview]);
  return browsing;
}
