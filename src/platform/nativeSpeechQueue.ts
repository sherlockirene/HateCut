import { json, remote } from "./remoteSession";
import { invoke } from "@tauri-apps/api/core";
import type { CueIssue, CueTarget, SpeechAction, SpeechJob, SpeechRepairResult, SpeechStage } from "../shared/speechQueue";

type Target = Pick<CueTarget, "assetId" | "stream">;

// Transport only. The caller still owns polling, generations, retries and worker leases.
export function speechQueueRequests(path: string) {
  return {
    status: () => speechRequest<SpeechJob[]>(path, { op: "status" }),
    cues: () => speechRequest<CueIssue[]>(path, { op: "cues" }),
    control: (target: Target, op: SpeechAction) => speechRequest<SpeechJob[]>(path, { op, ...target }),
    repair: (target: Target, stage?: SpeechStage) =>
      speechRequest<SpeechRepairResult>(path, { op: "repair_review", ...target, stage }),
    retry: (target: Target, cueIds: string[]) =>
      speechRequest<void>(path, { op: "retry_cues", ...target, cueIds }),
  };
}


export function speechRequest<T>(path: string, action: object) {
  if (remote) return json<T>(path, "speech", action);
  return invoke<T>("speech_action", { path, action });
}
