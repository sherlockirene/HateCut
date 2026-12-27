import { remote } from "./remoteSession";
import { invoke } from "@tauri-apps/api/core";

export type CliFeedback =
  | { kind: "edit" | "organize" | "queued" | "exported" }
  | { kind: "quotes"; count: number };

export type ReadingLocation = { paragraph: number; offset: number; length: number; digest: string };

export type CliActivity = {
  location?: ReadingLocation;
  id: string;
  command: string;
  source: "cli" | "codex";
  status: "running" | "complete" | "failed" | "stopped";
  startedAt: number;
  finishedAt?: number | null;
  errorCode?: string | null;
  feedback?: CliFeedback;
};

export function readCliActivity(path: string) {
  if (remote) return Promise.resolve([] as CliActivity[]);
  return invoke<CliActivity[]>("project_cli_activity", { path });
}
