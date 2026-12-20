import { describe, expect, it } from "vitest";
import { activityPollDelay, advanceActivity, initialActivity } from "./cliActivity";
import type { CliActivity } from "../../../platform/cliActivity";

const read = { id: "a", command: "document read", source: "cli", startedAt: 100, status: "running" } satisfies CliActivity;
const quotes = {
  id: "q", command: "document organize", source: "codex", startedAt: 180, finishedAt: 181,
  status: "complete", feedback: { kind: "quotes", count: 3 },
} satisfies CliActivity;
const queued = {
  ...quotes, id: "s", command: "speech handoff", feedback: { kind: "queued" },
} satisfies CliActivity;

describe("CLI operation feedback", () => {
  it("keeps reads, previews, errors without a commit and running probes silent; retains diagnostics outside the UI", () => {
    const idle = initialActivity(90);
    const calls: CliActivity[] = [read,
      { ...quotes, id: "preview", command: "document patch", feedback: undefined },
      { ...quotes, id: "failed", status: "failed", feedback: undefined },
      { ...quotes, id: "running", status: "running", feedback: undefined },
    ];
    const state = advanceActivity(idle, calls, 210);
    expect(state.view.phase).toBe("idle");
    expect(activityPollDelay(state, false)).toBe(600);
    expect(activityPollDelay(state, true)).toBe(150);
  });

  it("lights a fast committed write for at least 1.2 seconds and keeps its receipt for four", () => {
    const start = advanceActivity(initialActivity(90), [quotes], 600);
    expect(start.view).toMatchObject({ phase: "complete", active: true, feedback: { kind: "quotes", count: 3 } });
    expect(advanceActivity(start, [], 1799).view.active).toBe(true);
    const fading = advanceActivity(start, [], 1800);
    expect(fading.view).toMatchObject({ phase: "complete", active: false });
    expect(advanceActivity(fading, [], 4599).view.phase).toBe("complete");
    expect(advanceActivity(fading, [], 4600).view.phase).toBe("idle");
    expect(advanceActivity(initialActivity(190), [quotes], 210).view.phase).toBe("idle");
  });

  it("merges bursts and counts only distinct commits even through intermittent polls", () => {
    const one = advanceActivity(initialActivity(100), [quotes], 700);
    const missing = advanceActivity(one, [], 840);
    const twice = advanceActivity(missing, [quotes], 930);
    expect(twice.view.feedback).toEqual({ kind: "quotes", count: 3 });
    const second = { ...quotes, id: "q2", startedAt: 935, finishedAt: 940, feedback: { kind: "quotes" as const, count: 5 } };
    const merged = advanceActivity(twice, [quotes, second], 1000);
    expect(merged.view.feedback).toEqual({ kind: "quotes", count: 8 });
    expect(merged.view.active).toBe(true);
    const queue = advanceActivity(merged, [{ ...queued, finishedAt: 1030 }], 1100);
    expect(queue.view.feedback).toEqual({ kind: "queued" });
    expect(advanceActivity(queue, [], 4500).view.active).toBe(false);
  });

  it("caps continuous glow and notice without treating later background work as a new action", () => {
    let state = advanceActivity(initialActivity(100), [quotes], 500);
    for (let i = 1; i < 10; i++) {
      const now = 500 + i * 1000;
      const call = { ...quotes, id: "loop" + i, startedAt: now - 2, finishedAt: now - 1 };
      state = advanceActivity(state, [call], now);
      if (now >= 4100) expect(state.view.active).toBe(false);
    }
    expect(state.view.phase).toBe("idle");
    const next = advanceActivity(state, [{ ...queued, startedAt: 12_000, finishedAt: 12_001 }], 12_020);
    expect(next.view.active).toBe(true);
  });
});

it("完成通知退场后不再露出之前的 Codex 写入回执，保留新的操作", async () => {
  const { visibleActivity } = await import("./cliActivity");
  const { view } = advanceActivity(initialActivity(90), [quotes], 600);
  expect(visibleActivity(view, 182).phase).toBe("idle");
  expect(visibleActivity(view, 180)).toBe(view);
  const manual = { ...view, call: { ...quotes, source: "cli" as const } };
  expect(visibleActivity(manual, 182)).toBe(manual);
});
