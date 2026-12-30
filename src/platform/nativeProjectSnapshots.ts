import { invoke } from "@tauri-apps/api/core";

import { json, remote } from "./remoteSession";

function snapshot<T>(path: string, action: Record<string, unknown>) {
  return remote ? json<T>(path, "snapshots", action) : invoke<T>("project_snapshot", { path, action });
}

export type ProjectSnapshot = { id: number; parentId: number | null; lineageKnown: boolean; active: boolean; workspaceChanged?: boolean;
  name: string; createdMs: number; addedBytes: number; durationFrames: number; transcriptionPending: number; alignmentPending: number };

export function listProjectSnapshots(path: string) {
  return snapshot<ProjectSnapshot[]>(path, { op: "list" });
}

export function createProjectSnapshot(path: string, name: string) {
  return snapshot<ProjectSnapshot>(path, { op: "create", name });
}

export function restoreProjectSnapshot(path: string, id: number, revision: number, change?: number) {
  return snapshot<{ revision: number; change: number }>(path, { op: "restore", id, revision, change });
}

export function renameProjectSnapshot(path: string, id: number, name: string) {
  return snapshot<{ id: number }>(path, { op: "rename", id, name });
}

export function deleteProjectSnapshot(path: string, id: number) {
  return snapshot<{ releasedBytes: number }>(path, { op: "delete", id });
}
