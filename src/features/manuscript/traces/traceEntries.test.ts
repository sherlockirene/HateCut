import { expect, it } from "vitest";
import type { MainSequenceTrace } from "../../../shared/workspace";
import { deletionRegions, reviewTraces } from "./traceEntries";

it("puts only the original outer edges on their own deleted text, even when edits were made in reverse", () => {
  const trace = (deleteId: string, text: string): MainSequenceTrace => ({ frame: 73, deleteId, text, kind: "delete" });
  const tail = trace("end", "删段最后一句");
  tail.cutJoin = { left: "start", right: "end", order: ["start", "end"] };
  const hint = { ...trace("start", ""), kind: "delete_partial" } as const;
  const later = { ...trace("later", "独立的删痕"), frame: 180, cutJoin: { left: "later", right: "later" } };
  expect(deletionRegions([tail, hint, trace("start", "删段第一句"), later]).map(row =>
    [row.text, row.cutJoin])).toEqual([
    ["删段第一句删段最后一句", tail.cutJoin], ["独立的删痕", later.cutJoin],
  ]);
});

it("把同一接点的独立记录连成一个删除区，中间恢复后分成两区", () => {
  const row = (deleteId: string, frame = 10): MainSequenceTrace => ({ kind: "delete", deleteId, frame, text: deleteId });
  const a = row("a"), b = row("b"), c = row("c");
  a.cutJoin = { left: "a", right: "c", order: ["a", "b", "c"] };
  const joined = deletionRegions([b, c, a]);
  expect(joined).toHaveLength(1);
  expect(joined[0].text).toBe("abc");
  expect(joined[0].group).toEqual(["a","b","c"]);
  expect(joined[0].cutJoin).toEqual(a.cutJoin);
  a.cutJoin = { left: "a", right: "a" };
  c.frame = 11;
  c.cutJoin = { left: "c", right: "c" };
  const split = deletionRegions([a, c]);
  expect(split.map(item => item.group)).toEqual([undefined, undefined]);
  expect(split.map(item => item.cutJoin)).toEqual([{ left: "a", right: "a" }, { left: "c", right: "c" }]);
});

it("旧工程连续编号但有实际保留音频时不合并或提示清理", () => {
  const rows = reviewTraces([1,2].map(frame => ({kind:"delete", deleteId:"delete-9-"+frame,
    frame, audioFrames:30, text:"删", canRestore:true})));
  expect(rows.map(row=>row.id)).toEqual(["delete-9-1","delete-9-2"]);
  expect(rows.some(row=>"checkGaps" in row)).toBe(false);
});

it("把间隔并入连续删痕，外缘仍指向真实音频，整段恢复包含间隔", async () => {
  const { reviewTraces } = await import("./traceEntries");
  const order = ["a","gap","b","end"];
  const rows: MainSequenceTrace[] = order.map((deleteId,i) => ({ deleteId, frame: 7, canRestore: true,
    kind: i%2 ? "delete_partial" : "delete", text: i%2 ? "" : deleteId }));
  rows[0].cutJoin = { left:"a", right:"end", order };
  const visible = deletionRegions(rows);
  expect(visible.map(row => row.text)).toEqual(["ab"]);
  expect(visible[0].cutJoin).toEqual({ left:"a", right:"end", order });
  expect(reviewTraces(rows).map(row => row.group)).toEqual([order]);
  expect(deletionRegions([rows[1]])).toHaveLength(1);
});

it("正文和侧栏共享连续区域，重复提示只算一次，保留区隔开相邻文字", async () => {
  const { deletionRegions } = await import("./traceEntries");
  const order = ["a", "gap", "b"];
  const rows: MainSequenceTrace[] = order.map((deleteId, i) => ({
    deleteId, frame: 17, kind: i === 1 ? "delete_partial" : "delete",
    text: ["甲", "旧提示", "乙"][i], canRestore: true, audioFrames: 100,
  }));
  rows[0].cutJoin = { left: "a", right: "b", order };
  const regions = deletionRegions([rows[2],rows[1],{ ...rows[0], kind: "delete_partial" },rows[0]]);
  expect(regions).toHaveLength(1);
  expect(regions[0]).toMatchObject({ text: "甲乙", group: order, audioFrames: 300, deleteId: "a" });
  rows[2].frame++;
  expect(deletionRegions(rows)).toHaveLength(3);
  expect(deletionRegions([rows[1]])[0].kind).toBe("delete_partial");
});

it("同一文字锚点只标出真正保留的成片时间，不把原音画进连续删段", async () => {
  const { retainedBefore } = await import("./traceEntries");
  const row = (frame: number): MainSequenceTrace => ({ frame, kind: "delete", text: "删", deleteId: String(frame) });
  expect(retainedBefore(row(100), row(100))).toBeUndefined();
  expect(retainedBefore(row(100), row(1060))).toEqual({ start:100, label:"保留 0.02 秒" });
  expect(retainedBefore(row(0), row(337440))).toEqual({ start:0, label:"保留 7.03 秒" });
  expect(retainedBefore(undefined, row(100))).toBeUndefined();
});
