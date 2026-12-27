import { remote } from "./remoteSession";
import { editorRequest as invoke } from "./editorTransport";
import type { CutAudioPlan, CutAudioTarget, CutFrames, DeletedInput, DeletedView } from "../shared/cutAudio";
import type { MainSequenceDocument, ManuscriptFeed, mainTextTarget } from "../shared/mainSequence";
import type { StructureKind, TextDeleteSlice } from "../shared/multitrack";

type EditReceipt = { revision: number; change: number };
type DeleteTarget = TextDeleteSlice & { clipId?: string; wordId?: string };
// The native planner owns its targets. Return the whole plan unchanged.
type TextDeletePlan = { project: string; targets: unknown[]; text: string };
type JournalEdit =
  | ["timeline_edit", { revision: number; command: DesktopTimelineCommand }]
  | ["apply_text_delete", { plan: TextDeletePlan }]
  | ["timeline_history", { revision: number; forward: boolean }];

export async function readMainDocument(path: string): Promise<MainSequenceDocument> {
  const value = await invoke<ArrayBuffer | number[] | MainSequenceDocument>("timeline_document", { path });
  if (value instanceof ArrayBuffer || Array.isArray(value)) {
    const bytes = Array.isArray(value) ? Uint8Array.from(value) : new Uint8Array(value);
    return JSON.parse(new TextDecoder().decode(bytes)) as MainSequenceDocument;
  }
  return value;
}

export function readManuscriptChanges(path: string, after: number) {
  return invoke<ManuscriptFeed>("timeline_changes", { path, after });
}

export function prepareTextDelete(path: string, selection: DeleteTarget[]) {
  return invoke<TextDeletePlan>("prepare_text_delete", { path, selection, preciseOnly: true });
}

// Only operations with a persisted receipt may use this retry protocol.
// A lost reply is not proof that the native transaction failed.
export async function commitManuscriptEdit(path: string, ...[command, args]: JournalEdit) {
  const id = crypto.randomUUID();
  const submit = () => invoke<EditReceipt>(command, { ...args, path, operationId: id });
  const unknown = new Error("暂时无法确认这次编辑是否已保存。恢复连接后可核对正文与剪辑痕迹。");
  for (let attempt = 0; ; attempt++) {
    try { return await submit(); }
    catch (failure) {
      const code = failure && typeof failure === "object" && "code" in failure ? failure.code : undefined;
      if (code && code !== "PROJECT_IO") throw failure;
      const receipt = await invoke<EditReceipt | null>("timeline_operation", { path, id }).catch(() => { throw unknown; });
      if (receipt) return receipt;
      if (attempt > 0) throw unknown;
    }
  }
}

type TextTarget = NonNullable<ReturnType<typeof mainTextTarget>>;
type FrameRange = { start: number; end: number };
export function prepareCutAudio(path: string, revision: number, target: CutAudioTarget) {
  return invoke<CutAudioPlan>("timeline_cut_audio", { path, revision, target });
}

export function renderCutAudition(path: string, plan: CutAudioPlan, range: CutFrames) {
  return invoke<ArrayBuffer | number[]>("timeline_cut_audition", { path, revision: plan.revision, plan, range });
}

export function readDeletedAudio(path: string, revision: number, input: DeletedInput) {
  return invoke<DeletedView>("timeline_deleted_audio", { path, revision, input });
}

export function listenDeletedAudio(path: string, revision: number, deleteId: string, range: CutFrames, context: boolean, contextRange?: CutFrames) {
  return invoke<ArrayBuffer | number[]>("timeline_deleted_audition", { path, revision, input: { deleteId, range, context, contextRange } });
}

export function listenDeletionRegion(path: string, revision: number, deleteId: string, deleteIds: string[],
  range: CutFrames, selection?: CutFrames) {
  return invoke<ArrayBuffer | number[]>("timeline_deleted_audition", { path, revision, input: { deleteId, deleteIds, range, selection } });
}

export type DesktopTimelineCommand =
  | { op: "restore_delete_selection"; deleteIds: string[]; selection: FrameRange }
  | { op: "restore_delete_audio"; deleteId: string; range: FrameRange }
  | { op: "delete_ranges"; ranges: FrameRange[] }
  | ({ op: "move_range"; before: number } & FrameRange)
  | { op: "restore_move"; moveId: string }
  | { op: "restore_delete_group"; deleteIds: string[] }
  | { op: "restore_delete"; deleteId: string; selection?: FrameRange }
  | { op: "edit_cut_audio"; plan: CutAudioPlan; range: CutFrames; action: "adjust" }
  | { op: "insert_asset"; assetId: string; stream?: number; atFrame: number }
  | { op: "add_mark"; kind: string; origin: "user" | "agent"; note?: string; targets: TextTarget[] }
  | { op: "correct_text"; target: TextTarget; through: TextTarget; expected: string; text: string }
  | { op: "set_structure"; target: TextTarget; structure: StructureKind };

export type VersionedTimelineEdit = { path: string; revision: number; command: DesktopTimelineCommand };

export function writeTimelineEdit(request: VersionedTimelineEdit) {
  const { path, revision, command } = request;
  if (remote) return commitManuscriptEdit(path, "timeline_edit", { revision, command });
  return invoke<{ revision: number }>("timeline_edit", request);
}
