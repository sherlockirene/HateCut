type Version = { id: number; parentId: number | null };

export type VersionNode<T extends Version> = {
  item: T;
  children: VersionNode<T>[];
  missingParent: boolean;
};

export function snapshotTree<T extends Version>(items: T[]): VersionNode<T>[] {
  const nodes = new Map(items.map(item => [
    item.id, { item, children: [], missingParent: false } satisfies VersionNode<T>,
  ] as [number, VersionNode<T>]));
  const roots: VersionNode<T>[] = [];
  for (const node of nodes.values()) {
    const parentId = node.item.parentId;
    // A parent is always saved before its child.
    const parent = parentId !== null && parentId < node.item.id ? nodes.get(parentId) : undefined;
    if (parent) parent.children.push(node);
    else {
      node.missingParent = parentId !== null && parentId !== undefined;
      roots.push(node);
    }
  }
  return roots;
}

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
