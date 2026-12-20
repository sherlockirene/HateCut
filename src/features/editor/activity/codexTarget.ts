import { codexFollow } from "../../../platform/nativeEditorHandoff";
import type { CliActivity, ReadingLocation } from "../../../platform/cliActivity";

export async function matchesReading(text: string, location: ReadingLocation) {
  if (!crypto.subtle || location.offset < 0 || location.length < 1 || location.length > 64) return false;
  const fragment = Array.from(text).slice(location.offset, location.offset + location.length).join("");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fragment));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("") === location.digest;
}

export function targetArea(call: CliActivity) {
  if (call.source !== "codex" || call.status !== "complete") return;
  if (call.location || call.feedback?.kind === "quotes" || call.command === "document correct" && call.feedback) return "manuscript";
  if (call.feedback?.kind === "organize") return "outline";
  if (call.feedback?.kind === "edit") return "timeline";
}

type Area = NonNullable<ReturnType<typeof targetArea>>;
const regions = { manuscript: ".transcript-surface", outline: ".manuscript-outline", timeline: ".track-board" };
const items = { manuscript: ".piece.tagged", outline: ".outline-title", timeline: ".sequence-clip" };

function snapshot(root: HTMLElement, area: Area) {
  return Array.from(root.querySelectorAll<HTMLElement>(items[area]), element => ({
    element, key: element.dataset.clipId ?? element.dataset.piece ?? element.textContent,
    value: area === "timeline" ? element.style.cssText : element.textContent,
  }));
}

export function shouldFollow(enabled: boolean, playing: boolean, selected: boolean, idle: number) {
  return enabled && !playing && !selected && idle >= 4000;
}

export function createTargetFeedback(root: HTMLElement, opened: number) {
  let seen = new Set<string>();
  let generation = 0;
  let lastInteraction = 0;
  const interacted = () => { lastInteraction = Date.now(); };
  const manual = ["wheel", "touchmove", "pointerdown", "keydown"];
  for (const event of manual) root.addEventListener(event, interacted, { passive: true });
  let timer: number | undefined;
  const previous = { manuscript: snapshot(root, "manuscript"), outline: snapshot(root, "outline"), timeline: snapshot(root, "timeline") };
  let animation: Animation | undefined;
  function illuminate(element: HTMLElement) {
    animation?.cancel();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const fill = "inset 0 0 0 100vmax var(--selection-fill)";
    const light = "inset 0 0 0 0 transparent";
    const wash = [light, "inset 0 0 28px var(--selection-emphasis)", light];
    animation = element.animate({boxShadow: reduced ? [fill, fill] : element.matches(".track-board,.transcript-surface,.manuscript-outline")
      ? wash : [light, fill, light]}, {duration: 1450, easing: "ease-out"});
  }
  async function display(call: CliActivity, area: Area, token: number) {
    const region = root.querySelector<HTMLElement>(regions[area]);
    if (!region) return;
    if (call.location) {
      const block = region.querySelectorAll<HTMLElement>("p[data-anchor]")[call.location.paragraph - 1];
      if (!block) return;
      const text = () => Array.from(block.querySelectorAll("[data-piece]:not(.removed)"), part => part.textContent).join("");
      const original = text();
      if (!await matchesReading(original, call.location) || token !== generation || !root.contains(block) || text() !== original) return;
      illuminate(block);
      const enabled = await codexFollow();
      if (token !== generation || !root.contains(block) || original !== text()) return;
      const playing = !!root.querySelector('.transport-play[aria-label="暂停播放"], .audition.playing');
      const selected = !!root.querySelector("[data-selected-id]") || window.getSelection()?.isCollapsed === false;
      if (!shouldFollow(enabled, playing, selected, Date.now() - lastInteraction)) return;
      const pane = block.closest<HTMLElement>(".editor-manuscript");
      if (!pane) return;
      const bounds = pane.getBoundingClientRect();
      const target = block.getBoundingClientRect();
      if (target.top >= bounds.top + 50 && target.bottom <= bounds.bottom - 80) return;
      pane.scrollBy({top: target.top - bounds.top - bounds.height * .32,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"});
      return;
    }
    const before = previous[area];
    function changes() {
      const next = snapshot(root, area);
      previous[area] = next;
      const diff = next.filter((item, i) => before[i]?.key !== item.key || before[i]?.value !== item.value);
      if (!diff.length || !before.length && diff.length > 1) return false;
      illuminate(diff[0].element);
      return true;
    }
    if (!changes()) {
      illuminate(region);
      timer = window.setTimeout(changes, 600);
    }
  }
  return {
    update(calls: CliActivity[], now: number) {
      const fresh = calls.filter(call => !seen.has(call.id) && targetArea(call)
        && (call.finishedAt ?? 0) >= Math.max(opened, now - 3000));
      seen = new Set(calls.filter(c => c.status !== "running").map(c => c.id));
      const latest = fresh[fresh.length - 1];
      if (!latest) return;
      window.clearTimeout(timer);
      void display(latest, targetArea(latest)!, ++generation).catch(() => {});
    },
    dispose() {
      generation++;
      animation?.cancel();
      window.clearTimeout(timer);
      for (const event of manual) root.removeEventListener(event, interacted);
    },
  };
}
