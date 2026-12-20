import { afterEach, expect, test, vi } from "vitest";
import { writeGuidePrompt } from "./nativeEditorHandoff";

const fixture = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => fixture);
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

test("桌面指南只写系统剪贴板，不访问工程或启动 Codex", async () => {
  fixture.isTauri.mockReturnValue(true);
  fixture.invoke.mockResolvedValue(undefined);
  await writeGuidePrompt("示例提示");
  expect(fixture.invoke.mock.calls).toEqual([
    ["plugin:clipboard-manager|write_text", { text: "示例提示" }],
  ]);
});

test("浏览器预览走浏览器写入，失败不会冒充已复制", async () => {
  fixture.isTauri.mockReturnValue(false);
  const writeText = vi.fn().mockRejectedValue(new Error("blocked"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await expect(writeGuidePrompt("示例提示")).rejects.toThrow("blocked");
  expect(writeText).toHaveBeenCalledWith("示例提示");
  expect(fixture.invoke).not.toHaveBeenCalled();
});
