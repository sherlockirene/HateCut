export const finePhases: Record<string,string> = {
  prepare: "准备文稿", models: "检查语音组件", model: "识别口癖", scan: "检查原文和音频",
  traces: "生成剪辑痕迹", saving: "保存剪辑和快照",
};

export function finePercent(job: {total?: number; processed?: number}) {
  return job.total ? Math.floor(100 * (job.processed ?? 0) / job.total) : undefined;
}
