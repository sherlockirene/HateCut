import { invoke } from "@tauri-apps/api/core";
import { json, remote, request } from "./remoteSession";

export type Suggestion = {
  id: number; kind: string; original: string; frame: number | null; relocated: boolean;
  status: "pending" | "accepted" | "dismissed" | "stale";
  operation: { op: "pause" | "delete" | "replace" | "move"; reason?: string; target?: string;
    before?: { quote?: string; from?: { quote: string } } | null };
};
export type Version = { revision: number; change: number };
export type Collection = Version & { smooth: boolean; items: Suggestion[] };
export type Batch = Version & { ids: number[] };
export type Preview = { plan: string; beforeMs: number; afterMs: number;
  changes: { joins: { left: string; right: string }[] }[] };

function call<T>(path: string, input: object) {
  return remote ? json<T>(path, "suggestions", input) : invoke<T>("edit_suggestions", { path, input });
}
export const listSuggestions = (path: string) => call<Collection>(path, { op: "list", external: true });
export const previewSuggestions = (path: string, batch: Batch) => call<Preview>(path, { ...batch, op: "preview" });
export const decideSuggestions = (path: string, batch: Batch, plan?: string) =>
  call<Version>(path, { ...batch, op: plan ? "apply" : "dismiss", plan });

export async function suggestionAudio(path: string, batch: Batch, edited: boolean, signal: AbortSignal) {
  const input = { ...batch, op: "preview" };
  return remote ? (await request(path, "suggestion-audio", { input, edited },
    AbortSignal.any([signal, AbortSignal.timeout(30000)]))).arrayBuffer()
    : invoke<ArrayBuffer>("suggestion_audio", { path, input, edited });
}

export type FineSettings = { pauses?: boolean; enhance?: boolean; cleanup: "conservative" | "balanced" | "aggressive"; fillers?: boolean; repeats?: boolean; style: "natural" | "compact" | "custom"; minMs: number; keepMs: number };
export type FineTask = {
  phase: "idle" | "prepare" | "models" | "model" | "scan" | "traces" | "saving" | "done" | "stopped" | "failed" | "interrupted";
  readiness?: { vadReady: boolean; enhancement: boolean; jobs: import("../shared/speechQueue").SpeechJob[] };
  outcome?: "applied" | "empty" | "unavailable" | "skipped";
  breakdown?: Record<string, number>; sampleFrames?: Record<string, number>;
  skippedMuted?: number; skippedProtected?: number;
  candidateCount?: number; skippedTrack?: number; skippedTiming?: number; skippedRestored?: number; untimedCount?: number;
  ticket?: string; processed?: number; total?: number; count?: number;
  revision?: number; change?: number; appliedCount?: number; savedMs?: number; vadReady?: boolean; muted?: boolean;
  enhancement?: "active" | "unavailable" | "off" | "conservative";
};
export const fineStatus = (path: string, check = false) => call<FineTask>(path, { op: "fine_status", check });
export const stopFine = (path: string, ticket: string) => call<FineTask>(path, { op: "fine_stop", ticket });
export function directFine(path: string, version: Version, settings: FineSettings) {
  const input = { ...version, ...settings, op: "fine" };
  return remote ? request(path, "suggestions", input, AbortSignal.timeout(3600000)).then(r => r.json() as Promise<FineTask>)
    : call<FineTask>(path, input);
}
export const smoothJoins = (path: string, version: Version, enabled: boolean) =>
  call<Version>(path, { ...version, op: "smooth", enabled });
