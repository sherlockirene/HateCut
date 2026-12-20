import { expect, it } from "vitest";
import { matchesReading, targetArea } from "./codexTarget";

it("只匹配对应页的 Unicode 文字片段，旧稿不跟随", async () => {
  const location = { paragraph: 1, offset: 1, length: 2, digest: "5b2ffd746e67030654d2d1cf182d23b78c6d0bfc3df42be502a82e97ee4955f4" };
  expect(await matchesReading("甲🎙️乙", location)).toBe(true);
  expect(await matchesReading("甲新乙", location)).toBe(false);
  expect(await matchesReading("", location)).toBe(false);
});

it("只有已完成的本工程 Codex 操作点亮对应区域", () => {
  const call = { id: "1", command: "document organize", source: "codex", status: "complete",
    startedAt: 1, feedback: { kind: "organize" } } as const;
  expect(targetArea(call)).toBe("outline");
  expect(targetArea({ ...call, source: "cli" })).toBeUndefined();
  expect(targetArea({ ...call, status: "failed" })).toBeUndefined();
  expect(targetArea({ ...call, feedback: { kind: "edit" } })).toBe("timeline");
  expect(targetArea({ ...call, feedback: { kind: "quotes", count: 2 } })).toBe("manuscript");
});

it("手动滚动、选区、播放期间禁止自动跟随", async () => {
  const { shouldFollow } = await import("./codexTarget");
  expect(shouldFollow(true, false, false, 5000)).toBe(true);
  expect(shouldFollow(false, false, false, 5000)).toBe(false);
  expect(shouldFollow(true, true, false, 5000)).toBe(false);
  expect(shouldFollow(true, false, true, 5000)).toBe(false);
  expect(shouldFollow(true, false, false, 1000)).toBe(false);
});
