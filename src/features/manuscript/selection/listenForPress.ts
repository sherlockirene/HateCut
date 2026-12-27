// Preserve mouse-down ordering for desktop. In the manuscript a touch can
// still become a scroll, a long press or a pinch until the finger lifts.
export function listenForPress(press: (event: PointerEvent) => void) {
  let pending: PointerEvent | undefined;
  function cancel() { pending = undefined; }
  function down(event: PointerEvent) {
    cancel();
    if (event.pointerType !== "touch" || !(event.target instanceof Element) ||
        !event.target.closest(".editor-manuscript") || !document.querySelector("[data-touch-select]")) {
      press(event);
    } else if (event.isPrimary) pending = event;
  }
  function move(event: PointerEvent) {
    if (pending && Math.hypot(event.clientX - pending.clientX, event.clientY - pending.clientY) > 10) cancel();
  }
  function up(event: PointerEvent) {
    move(event);
    const start = pending;
    cancel();
    if (start?.pointerId === event.pointerId && event.timeStamp - start.timeStamp < 300) press(start);
  }
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", cancel, true);
  document.addEventListener("scroll", cancel, true);
  return () => {
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", cancel, true);
    document.removeEventListener("scroll", cancel, true);
  };
}
