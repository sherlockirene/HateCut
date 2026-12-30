import { useEffect, type RefObject } from "react";
import type { ReactZoomPanPinchRef } from "react-zoom-pan-pinch";

export const minScale = 0.08;
export const maxScale = 2.5;
const gain = 2;

export function useCanvasPinch(container: RefObject<HTMLDivElement | null>, controls: RefObject<ReactZoomPanPinchRef | null>) {
  useEffect(() => {
    const stage = container.current?.querySelector<HTMLElement>(".version-stage");
    if (!stage) return;
    let previous: number | undefined;
    type Gesture = Event & { scale: number; clientX: number; clientY: number };

    function apply(delta: number, event: WheelEvent | Gesture) {
      const api = controls.current;
      if (!api || !stage) return;
      const { scale, positionX, positionY } = api.instance.transformState;
      const next = Math.max(minScale, Math.min(maxScale, scale + delta));
      const box = stage.getBoundingClientRect();
      const x = Number.isFinite(event.clientX) ? event.clientX - box.left : box.width / 2;
      const y = Number.isFinite(event.clientY) ? event.clientY - box.top : box.height / 2;
      api.setTransform(x - (x - positionX) * next / scale, y - (y - positionY) * next / scale, next, 0);
    }
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Match the library's default smoothStep for a unit gain.
      if (!previous) apply(-event.deltaY * 0.001 * gain, event);
    }
    function start(event: Event) {
      if (!window.matchMedia("(pointer: fine)").matches) return;
      event.preventDefault();
      previous = (event as Gesture).scale || 1;
    }
    function change(event: Event) {
      const e = event as Gesture;
      if (!previous || !(e.scale > 0)) return;
      event.preventDefault();
      apply((e.scale - previous) * gain, e);
      previous = e.scale;
    }
    const end = () => { previous = undefined; };
    stage.addEventListener("wheel", wheel, { capture: true, passive: false });
    stage.addEventListener("gesturestart", start);
    stage.addEventListener("gesturechange", change);
    stage.addEventListener("gestureend", end);
    return () => {
      stage.removeEventListener("wheel", wheel, true);
      stage.removeEventListener("gesturestart", start);
      stage.removeEventListener("gesturechange", change);
      stage.removeEventListener("gestureend", end);
    };
  }, [container, controls]);
}
