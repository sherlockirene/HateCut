import type { KeyboardEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { useEditorShortcuts } from "./useEditorShortcuts";

class Target extends EventTarget {
  constructor(private field: boolean) { super(); }
  closest(selector: string) { return this.field && selector.includes("input") ? this : null; }
}

afterEach(() => { vi.unstubAllGlobals(); });

test.each(["metaKey", "ctrlKey"])("%s 输入框和输入法保留原生操作，正文快捷键可撤销、重做和取消暂存", modifier => {
  vi.stubGlobal("Element", Target);
  vi.stubGlobal("navigator", { platform: modifier === "ctrlKey" ? "Win32" : "MacIntel" });
  const travel = vi.fn();
  const cancelCut = vi.fn();
  const copy = vi.fn();
  let handle!: ReturnType<typeof useEditorShortcuts>;
  function Probe() {
    handle = useEditorShortcuts({}, {
      commands: { copy, canPaste: false, paste() {}, remove() {} },
      move: { cutSelection: { ids: ["a"], grain: "detail", first: 0, last: 0 }, pastingCut: { current: false },
        cancelCut, cutMainSelection() {}, async pasteMainSelection() {} },
      selection: { available: ["a"], canEdit: true }, documentRef: { current: null }, travel, revision: 3,
    });
    return null;
  }
  renderToStaticMarkup(<Probe />);
  const press = (key: string, field = false, isComposing = false, shiftKey = false, keyCode = 0, defaultPrevented = false) => {
    const preventDefault = vi.fn();
    handle({ key, target: new Target(field), defaultPrevented, nativeEvent: { isComposing, keyCode }, [modifier]: key !== "Escape",
      shiftKey, preventDefault } as unknown as KeyboardEvent);
    return preventDefault;
  };
  expect(press("x", true)).not.toHaveBeenCalled();
  expect(press("z", false, true)).not.toHaveBeenCalled();
  expect(press("v")).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
  press("z");
  press("z", false, false, true);
  expect(travel.mock.calls).toEqual([[2], [4]]);
  expect(press("z", false, false, false, 229)).not.toHaveBeenCalled();
  expect(press("z", false, false, false, 0, true)).not.toHaveBeenCalled();
  press("y");
  expect(travel.mock.calls).toEqual(modifier === "ctrlKey" ? [[2], [4], [4]] : [[2], [4]]);
  vi.stubGlobal("document", { querySelector: () => ({}) });
  expect(press("z")).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.stubGlobal("Element", Target);
  press("Escape");
  expect(cancelCut).toHaveBeenCalledOnce();
});
