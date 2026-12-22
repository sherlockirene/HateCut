export type CutFrames = { start: number; end: number };
export type CutEdge = "left" | "right";
export type CutAudioTarget = { kind: "endpoint"; deleteId: string; edge: CutEdge };
export type CutBoundary = { frame: number; occurrence: string; words: { text: string; start: number; end: number }[] };
export type CutAudioPlan = {
  target: CutAudioTarget; projectId: string; revision: number; change: number; assetId: string; stream: number;
  window: CutFrames; display: CutFrames; shade?: CutFrames; join: number; detail?: number[]; waveformSpan?: CutFrames; waveformError?: string; waveformErrorCode?: string; boundary?: CutBoundary; original: CutFrames; adjustable: boolean;
};
export type DeletedInput = { deleteId: string; window?: CutFrames; selection?: CutFrames };
export type DeletedView = {
  window: CutFrames; selected: CutFrames | null; detail: number[]; words: [number, number, string][];
};
export type DeletedAccess = {
  listenGroup?(deleteId: string, deleteIds: string[], range: CutFrames, selection?: CutFrames): Promise<ArrayBuffer | number[]>;
  restoreGroup?(deleteIds: string[], selection?: CutFrames): Promise<void>;
  revision: number;
  read(input: DeletedInput): Promise<DeletedView>;
  listen(deleteId: string, range: CutFrames, context: boolean, contextRange?: CutFrames): Promise<ArrayBuffer | number[]>;
  restore(deleteId: string, range: CutFrames): Promise<void>;
  stopPlayback(): void;
};
export type CutAudioAccess = {
  deleted?: DeletedAccess;
  prepare(target: CutAudioTarget): Promise<CutAudioPlan>;
  audition(plan: CutAudioPlan, range: CutFrames): Promise<ArrayBuffer | number[]>;
  apply(plan: CutAudioPlan, range: CutFrames): Promise<void>;
  stopPlayback(): void;
  timelineFrame?: number;
};
export const cutAudioRate = 48000;
export const cutLinePath = "M2 2 6 6 10 2 M6 6V16 M2 20 6 16 10 20";
