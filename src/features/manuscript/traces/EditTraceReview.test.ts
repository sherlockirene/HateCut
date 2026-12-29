import { expect, it } from "vitest";
import { reviewTraces } from "./traceEntries";

it("keeps one item per move or deletion and prefers the deleted words over a warning", () => {
  const list = reviewTraces([
    { kind: "move_origin", frame: 2, text: "移动的话", moveId: "m" },
    { kind: "delete_partial", frame: 3, text: "警告", deleteId: "d" },
    { kind: "delete", frame: 3, text: "删掉的话", deleteId: "d" },
    { kind: "move", frame: 5, text: "移动的话", moveId: "m" },
    { kind: "delete", frame: 7, text: "旧痕迹", id: "legacy-4" },
  ]);
  expect(list.map(({ id, text }) => [id, text])).toEqual([
    ["d", "删掉的话"], ["m", "移动的话"], ["legacy-4", "旧痕迹"],
  ]);
});

it("按自动精剪来源和时间顺序分页，恢复最后一处后回到有效页", async () => {
  const { tracePage } = await import("./traceEntries");
  const traces = reviewTraces(Array.from({length: 2231}, (_, i) => ({
    kind: "delete" as const, frame: i * 48000, text: "呃", deleteId: String(i),
    reason: i % 2 ? "自动精剪 · 缩短停顿" : "手动",
  })));
  const page = tracePage(traces, "fine", 0);
  expect(page.count).toBe(1115);
  expect(page.items).toHaveLength(50);
  expect(page.items[0].id).toBe("1");
  expect(tracePage(traces, "fine", 99).items).toHaveLength(15);
  expect(tracePage([], "fine", 1).index).toBe(0);
});
