import { hierarchy, tree } from "d3-hierarchy";
import { versionHistory } from "./versionHistory";

type Item = { id: number; parentId: number | null; active: boolean; name: string };
type Branch = { id: number; children: Branch[]; folded: number[] };

// Positive IDs belong to SQLite. Zero is the working copy, negative IDs
// identify a collapsed range by its first checkpoint.
export function versionMap(items: Item[], query: string, expanded: Set<number>) {
  const hits = new Set(query.trim() ? versionHistory(items, query, false).map(i => i.id) : []);
  const root: Branch = { id: -Infinity, children: [], folded: [] };
  const branches = new Map<number, Branch>();
  let head = root;
  for (const item of [...items].sort((a,b) => a.id-b.id)) {
    const parent = branches.get(item.parentId ?? -1) ?? root;
    const node: Branch = { id: item.id, children: [], folded: [] };
    parent.children.push(node);
    branches.set(item.id, node);
    if (item.active) head = node;
  }
  head.children.push({ id: 0, children: [], folded: [] });
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    node.children = node.children.map(first => {
      const chain: Branch[] = [];
      let end = first;
      while (end.children.length === 1 && end !== head && !hits.has(end.id)) {
        chain.push(end);
        end = end.children[0];
      }
      pending.push(end);
      if (chain.length >= 5 && !expanded.has(-1) && !expanded.has(chain[2].id)) {
        const folded = chain.slice(2,-1).map(c => c.id);
        chain[1].children = [{id:-folded[0], folded, children:[chain[chain.length-1]]}];
      }
      return first;
    });
  }
  const nodes = tree<Branch>().nodeSize([120,248]).separation(() => 1.15)(hierarchy(root)).descendants().slice(1);
  const top = nodes.reduce((min, n) => Math.min(min,n.x),Infinity);
  return nodes.map(n => ({
    id:n.data.id, folded:n.data.folded, hit:hits.has(n.data.id),
    parent:n.parent?.data === root ? null : n.parent!.data.id,
    x:n.y-248+32, y:n.x-top+32,
  }));
}
