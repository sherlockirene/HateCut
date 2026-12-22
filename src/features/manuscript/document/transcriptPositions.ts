import type { Node } from "@tiptap/pm/model";

type Piece = { block: Node; from: number; to: number };

// PM keeps object identity for unaffected paragraphs. Keep local offsets
// inside those paragraphs: an insertion above them changes one offset per
// paragraph, not every character or selection in the remainder of the draft.
export class TranscriptPositions {
  private offsets = new Map<Node, number>();
  private readonly ids = new Map<Node, { words: string[]; traces: string[] }>();
  private readonly pieces = new Map<string, Piece>();
  private readonly traces = new Map<string, Piece>();

  update(doc: Node) {
    const offsets = new Map<Node, number>();
    doc.forEach((block, start) => offsets.set(block, start + 1));
    for (const [block, ids] of this.ids) {
      if (offsets.has(block)) continue;
      for (const id of ids.words) this.pieces.delete(id);
      for (const id of ids.traces) this.traces.delete(id);
      this.ids.delete(block);
    }
    for (const block of offsets.keys()) {
      if (this.ids.has(block)) continue;
      const ids = { words: [] as string[], traces: [] as string[] };
      block.descendants((node, from) => {
        const token = node.marks.find(({ type }) => type.name === "sourcePiece")?.attrs;
        const value = { block, from, to: from + node.nodeSize };
        if (token?.id && !token.trace) {
          this.pieces.set(token.id, value);
          ids.words.push(token.id);
        } else if (token?.trace === "delete" && token.traceId) {
          this.traces.set(token.traceId, value);
          ids.traces.push(token.traceId);
        }
      });
      this.ids.set(block, ids);
    }
    this.offsets = offsets;
  }

  afterMidpoint(id: string, pos: number) {
    const span = this.get(id);
    return Boolean(span && pos * 2 >= span.from + span.to);
  }

  has(id: string) { return this.pieces.has(id); }

  get(id: string) { return this.range(this.pieces.get(id)); }
  getTrace(id: string) { return this.range(this.traces.get(id)); }

  private range(piece: Piece | undefined) {
    if (!piece) return;
    const offset = this.offsets.get(piece.block)!;
    return { from: offset + piece.from, to: offset + piece.to };
  }
}
