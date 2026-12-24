import { expect, test } from "vitest";
import { hostCapabilities, shortcut } from "./hostCapabilities";

test("桌面能力同时取决于桥接和系统，移动宿主不启用桌面入口", () => {
  expect(hostCapabilities(true, "Win32")).toMatchObject({ desktop: true, appUpdates: false, managedSpeech: false, storageCleanup: false, trash: false });
  expect(hostCapabilities(true, "MacIntel")).toMatchObject({ desktop: true, appUpdates: true, managedSpeech: true, storageCleanup: true, trash: true });
  expect(hostCapabilities(false, "Win32").desktop).toBe(false);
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
