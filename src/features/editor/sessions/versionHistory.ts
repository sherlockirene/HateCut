type Version = { id: number; parentId: number | null };
type HistoryItem = Version & { name: string; active: boolean };

export function versionHistory<T extends HistoryItem>(items: T[], query: string, currentOnly: boolean) {
  const byId = new Map(items.map(item => [item.id, item]));
  const path = new Set<number>();
  let node = items.find(item => item.active);
  while (node && !path.has(node.id)) {
    path.add(node.id);
    node = node.parentId !== null && node.parentId < node.id ? byId.get(node.parentId) : undefined;
  }
  const term = query.trim().toLowerCase();
  return items.filter(item => (!currentOnly || path.has(item.id)) &&
    (!term || (term.startsWith("#") ? term === "#" + item.id : item.name.toLowerCase().includes(term))))
    .sort((a, b) => b.id - a.id);
}

type TimedVersion = Version & { durationFrames: number; lineageKnown?: boolean };

export function durationDelta(frames: number) {
  if (!frames) return "时长不变";
  const seconds = Math.abs(frames) / 48000;
  const amount = seconds < 0.01 ? "不足 0.01 秒" :
    seconds < 60 ? Number(seconds.toFixed(2)) + " 秒" :
      Math.floor(seconds / 60) + " 分 " + Math.floor(seconds % 60) + " 秒";
  return (frames < 0 ? "缩短 " : "增加 ") + amount;
}

export function versionSummary(items: TimedVersion[], item: TimedVersion) {
  const parent = item.lineageKnown !== false && items.find(row => row.id === item.parentId && row.id < item.id);
  const children = items.filter(row => row.lineageKnown !== false && row.parentId === item.id && row.id > item.id);
  return [
    parent && `较 #${parent.id} ${durationDelta(item.durationFrames - parent.durationFrames)}`,
    children.length > 0 && `直接派生 ${children.length} 个版本`,
  ].filter(Boolean).join(" · ");
}
