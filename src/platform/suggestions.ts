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
export const listSuggestions = (path: string) => call<Collection>(path, { op: "list" });
export const previewSuggestions = (path: string, batch: Batch) => call<Preview>(path, { ...batch, op: "preview" });
export const decideSuggestions = (path: string, batch: Batch, plan?: string) =>
  call<Version>(path, { ...batch, op: plan ? "apply" : "dismiss", plan });

export async function suggestionAudio(path: string, batch: Batch, edited: boolean, signal: AbortSignal) {
  const input = { ...batch, op: "preview" };
  return remote ? (await request(path, "suggestion-audio", { input, edited },
    AbortSignal.any([signal, AbortSignal.timeout(30000)]))).arrayBuffer()
    : invoke<ArrayBuffer>("suggestion_audio", { path, input, edited });
}

export type FineSettings = { enhance?: boolean; cleanup: "conservative" | "balanced" | "aggressive"; automatic?: boolean; fillers?: boolean; repeats?: boolean; style: "natural" | "compact" | "custom"; minMs: number; keepMs: number };
export function analyzeFineEdit(path: string, version: Version, settings: FineSettings) {
  const input = { ...version, op: "analyze", ...settings };
  type Result = Version & { count: number; appliedCount: number; savedMs: number; enhancement: "off" | "active" | "conservative" | "unavailable"; vadReady: boolean };
  return remote ? request(path, "suggestions", input, AbortSignal.timeout(600000)).then(r => r.json() as Promise<Result>)
    : call<Result>(path, input);
}
export const smoothJoins = (path: string, version: Version, enabled: boolean) =>
  call<Version>(path, { ...version, op: "smooth", enabled });
