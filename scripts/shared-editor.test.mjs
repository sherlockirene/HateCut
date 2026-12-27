import { expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";

test("网页与桌面只维护一个编辑器和项目首页", () => {
  for (const file of ["editor.js", "editor.css", "index.html"]) {
    expect(existsSync("src-tauri/src/remote/" + file)).toBe(false);
  }
  const entry = readFileSync("src/app/RemoteSession.tsx", "utf8");
  expect(entry).toContain("<SharedSourceEditor");
  expect(entry).toContain("<ProjectHome");
});
