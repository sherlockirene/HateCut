import type { Node } from "@tiptap/pm/model";
import type { TextDeleteSlice } from "../../../shared/multitrack";

// Mouse, keyboard and touch all submit slices in the editor's UTF-16 coordinates.
export function transcriptSlices(doc: Node, start: number, end: number) {
  const slices: TextDeleteSlice[] = [];
  doc.nodesBetween(start, end, (node, position) => {
    const id = node.marks.find(({ type, attrs }) => type.name === "sourcePiece" && !attrs.trace)?.attrs.id;
    if (id && node.text) {
      slices.push({ id, text: node.text, from: Math.max(0, start - position), to: Math.min(node.text.length, end - position) });
    }
  });
  return slices;
}

type Segmenter = new () => { segment(text: string): Iterable<{ segment: string }> };
const Segment = (Intl as typeof Intl & { Segmenter?: Segmenter }).Segmenter;
const splitter = Segment && new Segment();
export function boundaries(text: string) {
  const steps = [0];
  const symbols = splitter ? Array.from(splitter.segment(text), part => part.segment) : Array.from(text);
  for (const symbol of symbols) steps.push(steps[steps.length - 1] + symbol.length);
  return steps;
}

// Skip structural positions and deletion decorations between surviving words.
export function nextBoundary(doc: Node, pos: number, direction: number) {
  const limit = doc.content.size;
  let cursor = pos;
  while (cursor >= 0 && cursor <= limit) {
    const other = Math.max(0, Math.min(limit, cursor + direction * 48));
    if (other === cursor) break;
    let best: number | undefined;
    doc.nodesBetween(Math.min(cursor, other), Math.max(cursor, other), (node, at) => {
      if (!node.text || !node.marks.some(m => m.type.name === "sourcePiece" && !m.attrs.trace)) return;
      const points = boundaries(node.text);
      for (const offset of direction > 0 ? points.slice(1) : points.slice(0, -1)) {
        const point = at + offset;
        if ((point - pos) * direction > 0 && (best === undefined || (best - point) * direction > 0)) best = point;
      }
    });
    if (best !== undefined) return best;
    cursor = other;
  }
  return pos;
}
