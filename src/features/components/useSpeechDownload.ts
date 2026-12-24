import { useSyncExternalStore } from "react";
import { requestComponent, type ComponentCatalog, type ComponentId } from "../../platform/nativeComponents";

type Operation = "setup" | "install" | "repair" | "remove";
type Task = { id: ComponentId | "speech"; op: Operation; catalog: ComponentCatalog; result: Promise<ComponentCatalog> };
let active: Task | undefined;
const listeners = new Set<() => void>();

function publish(task?: Task) {
  active = task;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useSpeechDownload() {
  return useSyncExternalStore(subscribe, () => active, () => undefined);
}

// One native transaction can outlive both the project and the home dialog.
export async function runSpeechDownload(op: Operation, catalog: ComponentCatalog, id: Task["id"] = "speech", directory?: string) {
  if (active) return;
  const result = requestComponent(op, id, op === "remove" ? undefined : directory);
  publish({ id, op, catalog, result });
  let polling = false;
  let finished = false;
  const timer = globalThis.setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      const next = await requestComponent("list");
      if (!finished) publish({ id, op, catalog: next, result });
    } catch { /* The native operation reports failures. */ }
    finally { polling = false; }
  }, 900);
  try {
    const next = await result;
    window.dispatchEvent(new Event("podcast-components-changed"));
    return next;
  } finally {
    finished = true;
    globalThis.clearInterval(timer);
    publish();
  }
}
