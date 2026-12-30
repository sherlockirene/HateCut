import { finePhases, finePercent } from "../../../shared/fineProgress";
import { useEffect, useState } from "react";
import { remote } from "../../../platform/remoteSession";
import { speechRequest } from "../../../platform/nativeSpeechQueue";
import type { ProjectEntry } from "../../../platform/projects";
import { partialCoverage, type SpeechJob } from "../../../shared/speechQueue";
import { sourcePrefix } from "./recentProjects";

type Status = { phase: string; jobs?: SpeechJob[]; fine?: { phase: string; processed?: number; total?: number } };
export function describeProcessing({ phase, jobs = [], fine }: Status) {
  if (fine && finePhases[fine.phase]) {
    const percent = finePercent(fine);
    return "自动精剪 · " + finePhases[fine.phase] + (percent === undefined ? "" : " " + percent + "%");
  }
  const paused = jobs.find(job => job.paused);
  if (paused) return ["语音已暂停", partialCoverage(paused)].filter(Boolean).join(" · ");
  if (jobs.some(job => job.cancelled)) return "语音已取消";
  const running = jobs.find(job => job.running || job.queued);
  if (running) {
    const name = running.runningKind === "punctuate" ? "补标点" :
      running.runningKind === "align" ? "字级对齐" : "语音转写";
    const total = running.transcriptionTotalUs;
    return name + (name === "语音转写" && total ? " " + Math.floor(100 * (running.transcribedUs ?? 0) / total) + "%" : "中");
  }
  const failed = jobs.find(job => job.failed);
  if (failed) return (failed.punctuation?.failed ? "补标点失败 · 已保留原文" :
    failed.alignment?.failed ? "字级对齐失败" : "语音处理失败") + " · 打开重试";
  if (jobs.some(job => job.review) && (phase === "done" || phase === "legacy" || phase === "restored")) return "有片段待核对";
  return ({
    restored: "已恢复版本 · 可按需重新处理",
    edited: "工程有修改，未自动精剪", stopped: "精剪已停止", missing: "精剪组件未就绪",
    failed: "精剪失败", multitrack: "多轨未精剪", speech: "等待处理", done: "处理完成",
  } as Record<string,string>)[phase] ?? "";
}

export function useProcessingProgress(projects: ProjectEntry[]) {
  const [labels, set] = useState<Record<string,string>>({});
  useEffect(() => {
    let closed = false;
    let timer: number;
    const targets = projects.filter(p => remote || p.id.startsWith(sourcePrefix));
    async function load() {
      if (!document.hidden) {
        for (const { id } of targets) {
          if (closed) return;
          try {
            const status = await speechRequest<Status>(remote ? id : id.slice(sourcePrefix.length), { op: "plan" });
            if (closed) return;
            const label = describeProcessing(status);
            set(old => old[id] === label ? old : { ...old, [id]: label });
            if (!finePhases[status.fine?.phase ?? ""] && status.phase !== "speech" && !status.jobs?.some(job => job.running || job.queued))
              inactive.add(id);
          } catch { /* A transient transport failure must not end progress tracking. */ }
        }
        for (let i = targets.length - 1; i >= 0; i--) if (inactive.has(targets[i].id)) targets.splice(i, 1);
      }
      if (!closed && targets.length) timer = window.setTimeout(load, 3500);
    }
    const inactive = new Set<string>();
    void load();
    return () => { closed = true; clearTimeout(timer); };
  }, [projects]);
  return labels;
}
