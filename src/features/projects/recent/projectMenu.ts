// Leave a four-pixel gap at the trigger and eight pixels at the viewport edge.
export function menuPlacement(top: number, bottom: number, header: number, viewport: number, content: number) {
  const before = Math.max(0, top - header - 12);
  const after = Math.max(0, viewport - bottom - 12);
  const above = content > after && before > after;
  return { above, height: above ? before : after };
}

export function menuIndex(key: string, current: number, count: number) {
  if (!count) return;
  switch (key) {
    case "Home": return 0;
    case "End": return count - 1;
    case "ArrowDown": return (current + 1) % count;
    case "ArrowUp": return current <= 0 ? count - 1 : current - 1;
  }
}

export function positionProjectMenu(trigger: HTMLButtonElement, panel: HTMLElement) {
  const view = trigger.ownerDocument.defaultView;
  if (!view) return;
  const header = trigger.closest(".project-home-shell")?.querySelector(".project-home-header");
  // Keyboard focus can land underneath the sticky toolbar after scrolling.
  const initial = trigger.getBoundingClientRect();
  if (initial.top < (header?.getBoundingClientRect().bottom ?? 0) || initial.bottom > view.innerHeight) {
    trigger.scrollIntoView({ block: "center" });
  }
  function update() {
    if (!view) return;
    const rect = trigger.getBoundingClientRect();
    const placement = menuPlacement(rect.top, rect.bottom, header?.getBoundingClientRect().bottom ?? 0,
      view.innerHeight, panel.scrollHeight + 2);
    panel.toggleAttribute("data-above", placement.above);
    panel.style.maxHeight = placement.height + "px";
  }
  update();
  view.addEventListener("resize", update);
  view.addEventListener("scroll", update, { capture: true });
  return () => {
    view.removeEventListener("resize", update);
    view.removeEventListener("scroll", update, { capture: true });
  };
}
