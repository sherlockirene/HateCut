import { cutAudioRate } from "../../../shared/cutAudio";
import type { MainSequenceTrace } from "../../../shared/workspace";

type Region = MainSequenceTrace & { group?: string[] };
export type ReviewTrace = Region & { id: string };

export function editTraceId(trace: MainSequenceTrace) {
  return trace.moveId ?? trace.deleteId ?? trace.id;
}

// Use the native, source-verified join order for both the editor and the
// sidebar. A legacy warning may share an ID with the deleted words.
export function deletionRegions(traces: readonly MainSequenceTrace[]): Region[] {
  const records = new Map<string, MainSequenceTrace>();
  for (const row of traces) {
    if (!row.deleteId) continue;
    const prior = records.get(row.deleteId);
    const preferred = prior?.kind === "delete" ? prior : row;
    records.set(row.deleteId, { ...preferred, cutJoin: prior?.cutJoin ?? row.cutJoin });
  }
  const regions = new Map<string, Region>();
  for (const row of records.values()) {
    const order = row.cutJoin?.order;
    if (!order || order.length < 2) continue;
    const members = order.map(id => records.get(id));
    if (!members.every((item): item is MainSequenceTrace => !!item && item.frame === row.frame &&
      item.canRestore !== false && (item.kind === "delete" || item.kind === "delete_partial"))) continue;
    const words = members.filter(item => item.kind === "delete" && item.text);
    const region: Region = {
      ...(words[0] ?? members[0]),
      group: order, cutJoin: row.cutJoin,
      text: words.length ? words.map(item => item.text).join("") : "已删除原音",
      audioFrames: members.reduce((n, item) => n + (item.audioFrames ?? 0), 0),
    };
    for (const id of order) regions.set(id, region);
  }
  const emitted = new Set<Region>();
  const result: Region[] = [];
  for (const row of traces) {
    if (!row.deleteId) { result.push(row); continue; }
    const region = regions.get(row.deleteId) ?? records.get(row.deleteId)!;
    if (emitted.has(region)) continue;
    emitted.add(region);
    result.push(region.kind === "delete" && !region.text ? { ...region, kind: "delete_partial" } : region);
  }
  return result;
}

export function reviewTraces(traces: Iterable<MainSequenceTrace>) {
  const entries = new Map<string, ReviewTrace>();
  for (const trace of deletionRegions([...traces])) {
    const id = editTraceId(trace);
    if (!id || trace.kind === "insert" || trace.kind === "move_origin") continue;
    entries.set(id, { ...trace, id });
  }
  return [...entries.values()].sort((a, b) => a.frame - b.frame);
}

// Called only within one anchor (no retained transcript word between rows).
export function retainedBefore(previous: MainSequenceTrace | undefined, current: MainSequenceTrace) {
  if (!previous?.deleteId || !current.deleteId || current.frame <= previous.frame) return;
  const seconds = (current.frame - previous.frame) / cutAudioRate;
  const duration = seconds < 0.001 ? "<0.001" : String(Number(seconds.toFixed(3)));
  return { start: previous.frame, label: "保留 " + duration + " 秒" };
}

export function tracePage(traces: readonly ReviewTrace[], filter: string, page: number) {
  const filtered = traces.filter(trace => {
    if (filter === "fine") return trace.reason?.startsWith("自动精剪 · ");
    return filter === "all" || (trace.kind === "move") === (filter === "move");
  });
  const size = 50;
  const pages = Math.ceil(filtered.length / size);
  const index = Math.max(0, Math.min(page, pages - 1));
  return { items: filtered.slice(index * size, (index + 1) * size), index, pages, count: filtered.length };
}
