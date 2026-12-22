import { describe, expect, it } from "vitest";
import { atSelectionEdge } from "./selectionHit";

describe("明确文字选区的命中", () => {
  it("吸收同一行边界的细微鼠标偏差，但不占相邻正文或下一行", () => {
    const box = { left: 20, top: 30, right: 73, bottom: 40 };
    expect(atSelectionEdge(box, 76, 38)).toBe(true);
    expect(atSelectionEdge(box, 77, 38)).toBe(false);
    expect(atSelectionEdge(box, 19, 41)).toBe(false);
    expect(atSelectionEdge({ ...box, right: 20 }, 20, 35)).toBe(false);
  });
});
