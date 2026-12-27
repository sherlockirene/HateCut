import type { Editor } from "@tiptap/react";
import { Selection } from "@tiptap/pm/state";
import { useEffect, useRef } from "react";

// A native range can arrive after pointerup, even after decorations were painted.
// Keep ordinary desktop selection for copying until a new gesture starts.
export function useTranscriptSelectionGuard(editor: Editor | null) {
  const mode = useRef<"native" | "custom" | "partial">("native");
  useEffect(() => {
    if (!editor) return;
    const root = editor.view.dom;
    const doc = root.ownerDocument;
    function reset() { mode.current = "native"; }
    function reconcile() {
      if (!editor || editor.isDestroyed || mode.current === "native") return;
      const native = doc.getSelection();
      if (!native?.rangeCount || native.isCollapsed) return;
      const range = native.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer) && !native.containsNode(root)) return;
      if (mode.current === "partial") {
        const { view, state } = editor;
        if (root.contains(range.commonAncestorContainer) &&
            (view.posAtDOM(range.startContainer, range.startOffset) > Selection.atStart(state.doc).from ||
             view.posAtDOM(range.endContainer, range.endOffset) < Selection.atEnd(state.doc).to)) return;
      }
      native.removeAllRanges();
      const { state, view } = editor;
      if (!state.selection.empty) {
        view.dispatch(state.tr.setSelection(Selection.near(state.selection.$head)).setMeta("addToHistory", false));
      }
    }
    function down(event: PointerEvent) {
      reset();
      const el = event.target;
      if (!editor || !(el instanceof Element) || event.button !== 0) return;
      const touch = event.pointerType === "touch" && root.closest("[data-touch-select]") &&
        root.contains(el) && el.closest('[data-piece], [data-edit-trace="delete"] del');
      const drag = root.contains(el) && el.closest("[data-drag-piece]") &&
        !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (touch || drag || el.closest(".range-handle, .range-steps, .tiptap-drag-handle")) {
        mode.current = "custom";
        reconcile();
      } else if (root.contains(el) && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        // A drag anchored inside a word cannot legitimately cover both document edges.
        const hit = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (hit && hit.pos > Selection.atStart(editor.state.doc).from &&
            hit.pos < Selection.atEnd(editor.state.doc).to) mode.current = "partial";
      }
    }
    function prevent(event: Event) {
      if (mode.current === "custom" && event.target instanceof Node && root.contains(event.target)) event.preventDefault();
    }
    root.addEventListener("mouseup", reconcile, true);
    doc.addEventListener("pointerdown", down, true);
    doc.addEventListener("keydown", reset, true);
    doc.addEventListener("selectstart", prevent, true);
    doc.addEventListener("selectionchange", reconcile);
    return () => {
      root.removeEventListener("mouseup", reconcile, true);
      doc.removeEventListener("pointerdown", down, true);
      doc.removeEventListener("keydown", reset, true);
      doc.removeEventListener("selectstart", prevent, true);
      doc.removeEventListener("selectionchange", reconcile);
    };
  }, [editor]);
  return (from: number, to: number) => {
    if (!editor || mode.current === "custom") return;
    const { doc } = editor.state;
    mode.current = from > Selection.atStart(doc).from || to < Selection.atEnd(doc).to ? "partial" : "native";
  };
}
