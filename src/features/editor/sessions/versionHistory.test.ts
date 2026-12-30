import { expect, it } from "vitest";
import { versionHistory, versionSummary } from "./versionHistory";
import { versionMap } from "./versionMap";

function layout(parents: (number | null)[]) {
  return versionMap(parents.map((parentId,i) => ({
    id:i+1, parentId, name:String(i+1), active:false,
  })).reverse(), "", new Set([-1]));
}

it("keeps branches and separates snapshots whose source was deleted", () => {
  const nodes = layout([null,99,1,3,1]);
  expect(nodes.filter(n => n.parent === 1).map(n => n.id)).toEqual([3,5]);
  expect(nodes.find(n => n.id === 4)?.parent).toBe(3);
  expect(nodes.find(n => n.id === 2)?.parent).toBeNull();
});

it("routes interleaved branches to their shared parent without overlapping", () => {
  const nodes = layout([null,1,2,2,3]).filter(n => n.id > 0);
  expect(nodes.sort((a,b) => a.id-b.id).map(n => n.parent)).toEqual([null,1,2,2,3]);
  expect(new Set(nodes.map(n => [n.x,n.y].join())).size).toBe(5);
});

it("keeps deep forks readable, searches by name or id and follows only the active path", () => {
  const chain = Array.from({length: 2000}, (_, i) => ({id:i+1, parentId:i || null, name:"历史", active:i===1999}));
  const other = {id:2001,parentId:10,name:"另一版",active:false};
  const items = [other,...chain];
  expect(versionHistory(items, "", true).map(x=>x.id)).toEqual(chain.reverse().map(x=>x.id));
  expect(versionHistory(items, "另一", false)).toEqual([other]);
  expect(versionHistory(items, "#2001", false)).toEqual([other]);
  expect(versionHistory([{...other,active:true,parentId:2001}], "", true)).toHaveLength(1);
});

it("compares the real parent even across branches and never guesses deleted origins", () => {
  const rows = [
    { id: 61, parentId: 7, durationFrames: 48000 },
    { id: 58, parentId: 57, durationFrames: 124800 },
    { id: 7, parentId: null, durationFrames: 96000 },
    { id: 8, parentId: 7, durationFrames: 96000 },
  ];
  expect(versionSummary(rows, rows[0])).toContain("较 #7 缩短 1 秒");
  expect(versionSummary(rows, rows[1])).not.toContain("缩短");
  expect(versionSummary(rows, rows[2])).toContain("直接派生 2 个版本");
  expect(versionSummary(rows, rows[3])).toContain("时长不变");
});
