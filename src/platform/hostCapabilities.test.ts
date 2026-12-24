import { expect, test } from "vitest";
import { hostCapabilities, redoShortcut, shortcut } from "./hostCapabilities";

test("桌面能力同时取决于桥接和系统，移动宿主不启用桌面入口", () => {
  expect(hostCapabilities(true, "Win32")).toMatchObject({ desktop: true, appUpdates: false, managedSpeech: true, referenceModels: false, storageCleanup: true, trash: true });
  expect(hostCapabilities(true, "MacIntel")).toMatchObject({ desktop: true, appUpdates: true, managedSpeech: true, referenceModels: true, storageCleanup: true, trash: true });
  expect(hostCapabilities(false, "Win32")).toMatchObject({ desktop: false, trash: false, storageCleanup: false });
  expect(hostCapabilities(true, "Linux x86_64").trash).toBe(false);
  expect(hostCapabilities(true, "Windows NT 10.0")).toMatchObject({ trash: true, storageUninstall: false, foreground: true });
  for (const platform of ["iPhone", "iPad", "Linux Android", "MacIntel Mobile/15E148"]) {
    expect(hostCapabilities(true, platform).desktop).toBe(false);
  }
});

test("快捷键按键盘平台显示", () => {
  for (const key of ["X", "C", "V"]) {
    expect(shortcut(key, "Win32")).toBe("Ctrl+" + key);
    expect(shortcut(key, "MacIntel")).toBe("⌘" + key);
  }
});

test("重做快捷键提示与系统一致", () => {
  expect(redoShortcut("Win32")).toBe("Ctrl+Y / Ctrl+Shift+Z");
  expect(redoShortcut("MacIntel")).toBe("⇧⌘Z");
});
