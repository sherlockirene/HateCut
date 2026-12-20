import { expect, test } from "vitest";
import type { SpeechCounts, SpeechJob } from "../../shared/speechQueue";
import { guidePages, guidePageFor, guideTargetsForSequence, recommendGuide } from "./guideStages";

const counts: SpeechCounts = { queued: 0, running: 0, done: 2, failed: 0, cancelled: 0, review: 0 };
function job(transcription: Partial<SpeechCounts> = {}, patch: Partial<SpeechJob> = {}): SpeechJob {
  return { ...counts, assetId: "demo", stream: 1, kind: "transcribe", transcription: { ...counts, ...transcription }, ...patch };
}
const input = { hasText: true, outlined: false, targets: [{ assetId: "demo", stream: 1, hasTranscript: true }], jobs: [] };

test("有可读完整文稿即可推荐大纲，有标题即可推荐粗剪，不等金句", () => {
  expect(recommendGuide(input)).toBe("manuscript");
  expect(recommendGuide({ ...input, outlined: true })).toBe("outline");
  expect(recommendGuide({ ...input, hasText: false })).toBe("empty");
});

test("主序列使用指定音轨或素材主轨，去重且不把其他素材和轨的任务算进来", () => {
  const assets = [{ id: "demo", media: { primaryStreamIndex: 1 }, alignedStreams: [1] },
    { id: "second", media: { primaryStreamIndex: 2 }, alignedStreams: [] }];
  const targets = guideTargetsForSequence([{ sourceId: "demo" }, { sourceId: "demo", stream: 1 },
    { sourceId: "second", stream: 3 }], assets);
  expect(targets).toEqual([{ assetId: "demo", stream: 1, hasTranscript: true },
    { assetId: "second", stream: 3, hasTranscript: false }]);
  expect(recommendGuide({ ...input, targets, jobs: [] })).toBe("empty");
  // A completed silent track alongside a readable one does not require a
  // track document, but silence alone is never a ready transcript.
  const silence = [job({}, { assetId: "second", stream: 3 })];
  expect(recommendGuide({ ...input, targets, jobs: silence })).toBe("manuscript");
  expect(recommendGuide({ ...input, hasText: false, targets, jobs: silence })).toBe("empty");
  expect(recommendGuide({ ...input, jobs: [
    job({ running: 1 }, { stream: 2 }), job({ failed: 1 }, { assetId: "elsewhere", stream: 1 }),
  ] })).toBe("manuscript");
  expect(recommendGuide({ ...input, targets, jobs: [
    job({ running: 1 }, { assetId: "second", stream: 3 }),
  ] })).toBe("progress");
});

test("当前轨部分文稿按实际转写阶段推荐，不被对齐或补标点挡住", () => {
  const expectStage = (job: SpeechJob, stage: string) => expect(recommendGuide({ ...input, jobs: [job] })).toBe(stage);
  expectStage(job({ running: 1 }, { runningKind: "transcribe" }), "progress");
  expectStage(job({ queued: 1 }, { runningKind: "align" }), "queued");
  expectStage(job({ queued: 1 }, { transcribePending: 0, paused: true }), "paused");
  expectStage(job({ failed: 1 }), "failed");
  expectStage(job({ cancelled: 1 }), "cancelled");
  expectStage(job({}, { queued: 4, running: 1, cancelled: 1, paused: true,
    runningKind: "punctuate", alignment: { ...counts, failed: 1 } }), "manuscript");
});

test("状态页只说明状态；翻页仍能复制经确认的三个独立示例", () => {
  expect(guidePages.recording.text).toBe("用 $podcast-edit，我准备剪一期播客，录音在【音频路径】，帮我建个 HateCut 项目。");
  expect(guidePages.progress.text).toBe("HateCut 正在转写，完成后就可以请 Codex 帮你理大纲。");
  expect(guidePages.manuscript.text).toBe("用 $podcast-edit，帮我通读这期文稿，理出大纲，标出值得保留的金句。");
  expect(guidePages.outline.text).toBe("用 $podcast-edit，按大纲帮我粗剪一版，删掉重复和跑题，保留金句和必要的上下文。");
  for (const state of ["progress", "queued", "paused", "failed", "cancelled", "empty"] as const) {
    expect(guidePageFor(state, "progress").copyable).toBe(false);
    for (const key of ["recording", "manuscript", "outline"] as const) {
      expect(guidePageFor(state, key).copyable).toBe(true);
    }
  }
});
