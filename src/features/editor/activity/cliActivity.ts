import { createContext } from "react";
import type { CliActivity, CliFeedback } from "../../../platform/cliActivity";

export type ActivityView = {
  phase: "idle" | "working" | "complete" | "failed" | "stopped";
  active: boolean;
  call?: CliActivity;
  feedback?: CliFeedback;
};

export const idleActivity: ActivityView = { phase: "idle", active: false };
export const CodexFinishedAt = createContext(0);

export function visibleActivity(view: ActivityView, finished: number) {
  return view.call?.source === "codex" && (view.call.finishedAt ?? Infinity) <= finished ? idleActivity : view;
}

export const glowMinimumMs = 1200;
export const receiptMs = 4000;
const burstGapMs = 2400;
const glowCapMs = 3600;
const noticeCapMs = 8000;

type ActivityState = {
  openedAt: number;
  observed: Map<string, CliActivity>;
  handled: Map<string, number>;
  view: ActivityView;
  burst?: { first: number; last: number; glowUntil: number; noticeUntil: number; quotes: number };
};

export function activityPollDelay(state: ActivityState, demo: boolean) {
  return demo || state.view.phase !== "idle" ? 150 : 600;
}

export function initialActivity(openedAt: number): ActivityState {
  return { openedAt, observed: new Map(), handled: new Map(), view: idleActivity };
}

export function advanceActivity(state: ActivityState, calls: CliActivity[], now: number, demo = false): ActivityState {
  const observed = new Map(calls.map(call => [call.id, call]));
  const handled = new Map([...state.handled].filter(([, seen]) => now - seen < 15_000));
  const fresh = calls.filter(call => {
    if (call.status === "running" || handled.has(call.id) || (!call.feedback && !demo)) return false;
    const prior = state.observed.get(call.id);
    return prior ? prior.status === "running"
      : (call.finishedAt ?? call.startedAt) >= state.openedAt;
  }).sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt));

  if (demo && !fresh.length) {
    const running = [...calls].reverse().find(call => call.status === "running");
    if (running) {
      return { ...state, observed, handled, view: { phase: "working", active: true, call: running },
        burst: { first: now, last: now, glowUntil: now + glowMinimumMs, noticeUntil: now + receiptMs, quotes: 0 } };
    }
    const stopped = [...state.observed.values()].find(call => call.status === "running" && !observed.has(call.id));
    if (stopped) fresh.push({ ...stopped, status: "stopped" });
  }

  for (const result of fresh) handled.set(result.id, now);
  let { burst, view } = state;
  const result = fresh[fresh.length - 1];
  if (result && result.status !== "running") {
    const grouped = burst && now - burst.last < burstGapMs ? burst : undefined;
    const first = grouped?.first ?? now;
    const addedQuotes = fresh.reduce((sum, call) =>
      sum + (call.feedback?.kind === "quotes" ? call.feedback.count : 0), 0);
    const quotes = (grouped?.quotes ?? 0) + addedQuotes;
    burst = { first, last: now, quotes,
      glowUntil: Math.min(first + glowCapMs, now + glowMinimumMs),
      noticeUntil: Math.min(first + noticeCapMs, now + receiptMs) };
    const feedback = result.feedback?.kind === "quotes" ? { kind: "quotes", count: quotes } as const : result.feedback;
    view = now >= burst.noticeUntil ? idleActivity : {
      phase: result.status, active: now < burst.glowUntil, call: result, feedback,
    };
  } else if (burst && view !== idleActivity) {
    if (now >= burst.noticeUntil) view = idleActivity;
    else if (view.active && now >= burst.glowUntil) view = { ...view, active: false };
  }
  return { ...state, observed, handled, burst, view };
}

export function dismissActivity(state: ActivityState): ActivityState {
  return { ...state, view: idleActivity };
}
