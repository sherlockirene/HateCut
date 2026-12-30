import { expect, it } from "vitest";
import { snapshotTree } from "./snapshotTree";

it("keeps branches and identifies snapshots whose source was deleted", () => {
  const nodes = snapshotTree([
    { id: 5, parentId: 1 },
    { id: 4, parentId: 3 },
    { id: 3, parentId: 1 },
    { id: 2, parentId: 99 },
    { id: 1, parentId: null },
  ]);
  const root = nodes.find(node => node.item.id === 1);
  expect(root?.children.map(node => node.item.id)).toEqual([5, 3]);
  expect(root?.children[1].children[0].item.id).toBe(4);
  expect(nodes.find(node => node.item.id === 2)?.missingParent).toBe(true);
});

it("keeps deep forks readable, searches by name or id and follows only the active path", async () => {
  const { versionHistory } = await import("./snapshotTree");
  const chain = Array.from({length: 2000}, (_, i) => ({id:i+1, parentId:i || null, name:"历史", active:i===1999}));
  const other = {id:2001,parentId:10,name:"另一版",active:false};
  const items = [other,...chain];
  expect(versionHistory(items, "", true).map(x=>x.id)).toEqual(chain.reverse().map(x=>x.id));
  expect(versionHistory(items, "另一", false)).toEqual([other]);
  expect(versionHistory(items, "#2001", false)).toEqual([other]);
  expect(versionHistory([{...other,active:true,parentId:2001}], "", true)).toHaveLength(1);
});
