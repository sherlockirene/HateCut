import { invoke } from "@tauri-apps/api/core";
import { json, remote, request } from "./remoteSession";
import type { MainSequenceDocument } from "../shared/mainSequence";

// Shared hooks own selection planning, operation IDs, retries and change merging.
// The browser sends only project-scoped data. The HTTP host never dispatches arbitrary IPC.
export const documents = new Map<string, MainSequenceDocument>();
export async function editorRequest<T>(command: string, args: { path: string; [key: string]: unknown }): Promise<T> {
  if (!remote) return invoke<T>(command, args);
  const { path, ...input } = args;
  switch (command) {
    case "timeline_document":
      return json<T>(path, "document");
    case "prepare_text_delete":
      return { revision: documents.get(path)?.revision, selection: input.selection } as T;
    case "apply_text_delete":
      return json<T>(path, "edit", { op: "delete", ...(input.plan as object), operationId: input.operationId });
    case "timeline_history":
      return json<T>(path, "edit", { ...input, op: input.forward ? "redo" : "undo" });
    case "timeline_edit":
      return json<T>(path, "edit", { ...input, op: "command", operationId: crypto.randomUUID() });
    case "timeline_deleted_audition":
    case "timeline_cut_audition":
      return (await request(path, command === "timeline_deleted_audition" ? "deleted" : "join", input)).arrayBuffer() as Promise<T>;
    default:
      return json<T>(path, "read", { ...input, op: command });
  }
}
