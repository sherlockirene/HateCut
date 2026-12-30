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
