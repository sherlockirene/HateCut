export const defaults = {
  transcribe: true, punctuate: true, align: true, fillers: true,
  repeats: true, pauses: true, enhance: true,
};
export type ProcessingPlan = typeof defaults;
type Key = keyof ProcessingPlan;
const parent: Partial<Record<Key, Key>> = {
  punctuate: "transcribe", align: "transcribe", fillers: "align",
  repeats: "align", pauses: "align", enhance: "fillers",
};
export function toggle(current: ProcessingPlan, key: Key): ProcessingPlan {
  const next = { ...current };
  function set(item: Key, enabled: boolean) {
    next[item] = enabled;
    const prerequisite = parent[item];
    if (enabled && prerequisite) set(prerequisite, true);
    if (!enabled) for (const child of Object.keys(parent) as Key[]) {
      if (parent[child] === item) set(child, false);
    }
  }
  set(key, !current[key]);
  return next;
}
export function speechOnly(plan: ProcessingPlan) {
  return { ...plan, fillers: false, repeats: false, pauses: false, enhance: false };
}
