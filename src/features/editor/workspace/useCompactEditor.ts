import { useSyncExternalStore } from "react";

const query = "(max-width: 700px), (max-width: 960px) and (pointer: coarse)";
function compact() {
  return typeof window !== "undefined" && !!window.matchMedia?.(query).matches;
}
function subscribe(refresh: () => void) {
  const media = window.matchMedia?.(query);
  media?.addEventListener?.("change", refresh);
  return () => media?.removeEventListener?.("change", refresh);
}
export function useCompactEditor() {
  return useSyncExternalStore(subscribe, compact, () => false);
}
