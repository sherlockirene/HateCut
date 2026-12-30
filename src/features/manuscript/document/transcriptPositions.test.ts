import { expect, it } from "vitest";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { changedTranscriptBlocks } from "./transcriptProjection";
import { buildTranscriptHighlights } from "./transcriptDecorations";
import { TranscriptPositions } from "./transcriptPositions";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*", attrs: { anchor: { default: null } } },
    text: {},
  },
  marks: { sourcePiece: { attrs: { id: {}, trace: { default: false }, traceId: { default: null } } } },
});
const paragraph = (id: string, text: string) => schema.node("paragraph", { anchor: id }, [
  schema.text(text, [schema.mark("sourcePiece", { id })]),
]);

it("doesn't reindex retained paragraphs; offsets, selection and playback ranges survive disjoint edits", () => {
  const positions = new TranscriptPositions();
  const selected = paragraph("middle", "选中文本");
  const old = schema.node("doc", null, [paragraph("A", "待"), selected, paragraph("C", "尾")]);
  const next = schema.node("doc", null, [paragraph("A", "已经对齐！"), selected, paragraph("C", "尾部补全")]);
  positions.update(old);
  const middle = positions.get("middle")!;
  const state = EditorState.create({ doc: old, selection: TextSelection.create(old, middle.from + 1, middle.to - 1) });
  const tr = state.tr;
  for (const { from, to, start, end } of changedTranscriptBlocks(old, next)) {
    tr.replaceWith(from, to, next.content.cut(start, end));
  }
  positions.update(tr.doc);
  expect(tr.doc.child(1)).toBe(selected);
  expect(tr.doc.textBetween(tr.selection.from, tr.selection.to)).toBe("中文");
  expect(positions.get("middle")!.from).toBe(tr.selection.from - 1);
  const last = positions.get("C")!;
  expect(tr.doc.textBetween(last.from, last.to)).toBe("尾部补全");
  positions.update(old);
  expect(positions.get("middle")).toEqual(middle);
  positions.update(schema.node("doc", null, [selected]));
  expect(positions.has("C")).toBe(false);
  expect(positions.get("middle")!.from).toBe(1);
});

it("paints only the selected letters of a deletion trace, even without a regular selection", () => {
  const positions = new TranscriptPositions();
  const trace = schema.node("paragraph", null, [
    schema.text("音频剪口", [schema.mark("sourcePiece", { id: "hint", trace: "delete_partial", traceId: "cut" })]),
    schema.text("他😀说好", [schema.mark("sourcePiece", { id: "original", trace: "delete", traceId: "cut" })]),
  ]);
  const before = schema.node("doc", null, [paragraph("A", "开头"), trace]);
  const next = schema.node("doc", null, [paragraph("A", "更长的开头"), trace]);
  for (const doc of [before, next]) {
    positions.update(doc);
    const highlights = buildTranscriptHighlights(doc, positions, { selected: [],
      selectedTrace: { id: "cut", start: 1, end: 3 }, dropIndicator: "" },
      null, undefined, { cancelDelete() {}, reviewGap() {} }).find();
    expect(highlights).toHaveLength(1);
    expect(doc.textBetween(highlights[0].from, highlights[0].to)).toBe("😀说");
    const expanded = buildTranscriptHighlights(doc, positions, { selected: [], expandedTrace:"cut",
      selectedTrace:{id:"cut",start:1,end:3},dropIndicator:"" }, null, undefined,
      {cancelDelete(){}, reviewGap(){}}).find();
    expect(expanded.map(d => doc.textBetween(d.from,d.to)).sort()).toEqual(["他😀说好","😀说"].sort());
  }
});

it("单击对齐单元按最近边界定位，右半落在下一单元之前", () => {
  const positions = new TranscriptPositions();
  positions.update(schema.node("doc", null, [paragraph("word", "hello")]));
  expect(positions.afterMidpoint("word", 3)).toBe(false);
  expect(positions.afterMidpoint("word", 4)).toBe(true);
});
