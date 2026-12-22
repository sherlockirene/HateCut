type Box = { left: number; top: number; right: number; bottom: number };

export function atSelectionEdge(box: Box, x: number, y: number) {
  return box.right > box.left && box.bottom > box.top &&
    x >= box.left - 3 && x <= box.right + 3 &&
    y >= box.top && y <= box.bottom;
}

export function hitsTextSelection(root: Element, ids: ReadonlySet<string>, x: number, y: number) {
  return [...root.querySelectorAll<HTMLElement>("[data-selected-id]")].some(node =>
    ids.has(node.dataset.selectedId ?? "") &&
    Array.from(node.getClientRects()).some(box => atSelectionEdge(box, x, y)));
}
