import { expect, it } from "vitest";
import { versionMap } from "./versionMap";

it("keeps roots separate, preserves named forks and expands intermediate hits", () => {
  const items = Array.from({length:61}, (_, i) => ({id:i+1,parentId:i||null,name:"过程",active:i===60}));
  items[6].parentId=null;
  items[7].parentId=1;
  items[58].parentId=7;
  items[60].parentId=7;
  const map=versionMap(items, "",new Set());
  const get=(id:number)=>map.find(n=>n.id===id)!;
  expect(get(61).parent).toBe(7);
  expect(get(0).parent).toBe(61);
  expect(get(7).parent).toBeNull();
  expect(get(58).x).toBeGreaterThan(get(1).x);
  expect(map.length).toBeLessThan(20);
  expect(versionMap(items,"#33",new Set()).some(n=>n.id===33)).toBe(true);
  expect(versionMap(items,"",new Set([-1])).length).toBe(62);
});

it("does not invent an edge for a deleted source or a cycle",()=>{
  const items=[{id:4,parentId:3,name:"a",active:false},{id:6,parentId:6,name:"b",active:false}];
  expect(versionMap(items,"",new Set()).every(n=>n.parent===null)).toBe(true);
});
