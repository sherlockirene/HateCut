import { Schema } from "@tiptap/pm/model";
import { expect, it } from "vitest";
import { boundaries, nextBoundary, transcriptSlices } from "./transcriptRange";

const schema = new Schema({
  nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*" }, text: {} },
  marks: { sourcePiece: { attrs: { id: {}, trace: { default: null } } } },
});
const piece = (id: string, text: string, trace?: string) =>
  schema.text(text, [schema.mark("sourcePiece", { id, trace })]);
const doc = schema.node("doc", null, [
  schema.node("paragraph", null, [piece("a", "甲🌍"), piece("old", "已删", "delete")]),
  schema.node("paragraph", null, [piece("b", "乙丙")]),
]);

it("精调按完整字符移动并跳过跨段痕迹", () => {
  expect(boundaries("你👨‍👧好")).toEqual([0, 1, 6, 7]);
  expect(nextBoundary(doc, 1, -1)).toBe(1);
  expect(nextBoundary(doc, 2, 1)).toBe(4);
  expect(nextBoundary(doc, 4, 1)).toBe(9);
  expect(nextBoundary(doc, 8, -1)).toBe(2);
  expect(nextBoundary(doc, 10, 1)).toBe(10);
  expect(transcriptSlices(doc, 2, 9)).toEqual([
    { id: "a", text: "甲🌍", from: 1, to: 3 },
    { id: "b", text: "乙丙", from: 0, to: 1 },
  ]);
});
