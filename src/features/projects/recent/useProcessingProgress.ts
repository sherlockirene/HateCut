import { useEffect, useState } from "react";
import { remote } from "../../../platform/remoteSession";
import { speechRequest } from "../../../platform/nativeSpeechQueue";
import type { ProjectEntry } from "../../../platform/projects";
import type { SpeechJob } from "../../../shared/speechQueue";
import { sourcePrefix } from "./recentProjects";

type Status = { phase: string; jobs?: SpeechJob[]; fine?: { phase: string; processed?: number; total?: number } };
export function describeProcessing({ phase, jobs = [], fine }: Status) {
  if (phase === "legacy" || phase === "off") return "";
  if (jobs.some(job => job.failed)) return "语音处理失败 · 打开重试";
  if (jobs.some(job => job.paused)) return "语音已暂停";
  if (jobs.some(job => job.cancelled)) return "语音已取消";
  const running = jobs.find(job => job.running || job.queued);
  if (running) {
    const name = running.runningKind === "punctuate" ? "补标点" :
      running.runningKind === "align" ? "字级对齐" : "语音转写";
    const total = running.transcriptionTotalUs;
    return name + (name === "语音转写" && total ? " " + Math.floor(100 * (running.transcribedUs ?? 0) / total) + "%" : "中");
  }
  if (fine && ["prepare","models","model","scan","traces","saving"].includes(fine.phase))
    return "自动精剪" + (fine.total ? " " + Math.floor(100 * (fine.processed ?? 0) / fine.total) + "%" : "中");
  return ({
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
            if (status.phase !== "speech" && !status.jobs?.some(job => job.running || job.queued))
              inactive.add(id);
          } catch { inactive.add(id); }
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
