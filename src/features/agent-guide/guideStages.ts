import type { MainSequenceClip } from "../../shared/mainSequence";
import type { SpeechJob } from "../../shared/speechQueue";

export const codexReadyMessage = "已就绪！打开 Codex，使用 $podcast-edit 技能，就可以整理大纲、标记金句或做粗剪。快去试试吧！";

export const guidePages = {
  recording: { stage: "新录音", text: "用 $podcast-edit，我准备剪一期播客，录音在【音频路径】，帮我建个 HateCut 项目。", copyable: true },
  progress: { stage: "转写中", text: "HateCut 正在转写，完成后就可以请 Codex 帮你理大纲。", copyable: false },
  manuscript: { stage: "文稿就绪", text: "用 $podcast-edit，帮我通读这期文稿，理出大纲，标出值得保留的金句。", copyable: true },
  outline: { stage: "准备粗剪", text: "用 $podcast-edit，按大纲帮我粗剪一版，删掉重复和跑题，保留金句和必要的上下文。", copyable: true },
} as const;

const statusPages = {
  queued: { stage: "等待转写", text: "转写已排队，文稿完成后就可以请 Codex 帮你理大纲。" },
  paused: { stage: "转写已暂停", text: "文稿还没转写完。请在 HateCut 继续处理，完成后再请 Codex 帮你理大纲。" },
  failed: { stage: "转写失败", text: "有些音频没能转成文字。请在 HateCut 重试这些片段。" },
  cancelled: { stage: "转写已取消", text: "文稿还没转写完。请在 HateCut 继续处理或导入字幕。" },
  empty: { stage: "暂无文稿", text: "还没有可读的文稿。请先在 HateCut 转写音频或导入字幕。" },
} as const;

export type GuidePage = keyof typeof guidePages;
export type GuideRecommendation = GuidePage | keyof typeof statusPages;
type GuideTarget = { assetId: string; stream: number; hasTranscript: boolean };
type GuideAsset = { id: string; media: { primaryStreamIndex: number }; alignedStreams: readonly number[] };
type GuideClip = Pick<MainSequenceClip, "sourceId" | "stream">;

const targetKey = (id: string, stream: number) => JSON.stringify([id, stream]);

export function guideTargetsForSequence(clips: readonly GuideClip[], assets: readonly GuideAsset[]) {
  const inventory = new Map(assets.map(asset => [asset.id, asset]));
  const targets = new Map<string, GuideTarget>();
  for (const clip of clips) {
    const asset = inventory.get(clip.sourceId);
    if (!asset) continue;
    const stream = clip.stream ?? asset.media.primaryStreamIndex;
    // alignedStreams registers a readable track document, not completion of
    // word alignment. The transcription counts below gate incomplete writing.
    targets.set(targetKey(asset.id, stream), { assetId: asset.id, stream, hasTranscript: asset.alignedStreams.includes(stream) });
  }
  return [...targets.values()];
}

export function guideDefaultPage(recommendation: GuideRecommendation): GuidePage {
  return recommendation in statusPages ? "progress" : recommendation as GuidePage;
}

export function guidePageFor(recommendation: GuideRecommendation, page: GuidePage) {
  return page === "progress" && recommendation in statusPages
    ? { ...statusPages[recommendation as keyof typeof statusPages], copyable: false }
    : guidePages[page];
}

export function recommendGuide({ hasText, outlined, targets, jobs }: {
  hasText: boolean; outlined: boolean; targets: readonly GuideTarget[]; jobs: readonly SpeechJob[];
}): GuideRecommendation {
  const selected = new Set(targets.map(({ assetId, stream }) => targetKey(assetId, stream)));
  const finished = new Set<string>();
  let queued = false;
  let paused = false;
  let failed = false;
  let cancelled = false;
  for (const job of jobs) {
    const key = targetKey(job.assetId, job.stream);
    if (!selected.has(key)) continue;
    const counts = job.transcription ?? (job.kind === "transcribe" ? job : undefined);
    const running = job.transcription?.running ?? ((job.runningKind ?? job.kind) === "transcribe" ? job.running : 0);
    const pending = job.transcription ? job.transcription.running + job.transcription.queued
      : job.transcribePending ?? (counts ? running + counts.queued : 0);
    if (pending && !job.paused && running) return "progress";
    if (pending) {
      if (job.paused) paused = true;
      else queued = true;
    }
    // A successfully processed silent track may never create a document.
    if (!pending && counts?.done && !counts.failed && !counts.cancelled && !counts.review) finished.add(key);
    failed ||= Boolean(counts?.failed);
    cancelled ||= Boolean(counts?.cancelled);
  }
  if (queued) return "queued";
  if (paused) return "paused";
  if (failed) return "failed";
  if (cancelled) return "cancelled";
  if (!hasText || targets.some(track => !track.hasTranscript && !finished.has(targetKey(track.assetId, track.stream)))) return "empty";
  return outlined ? "outline" : "manuscript";
}
