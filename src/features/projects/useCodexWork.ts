import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { listenForCodexWork, type CodexWork } from "../../platform/nativeProjects";
import type { IntakeNotice } from "./AgentIntakeFeedback";

const messages: Record<string, string> = {
  preparing: "正在准备录音", prepared: "录音已导入", reading: "正在阅读文稿",
  analysis: "正在梳理内容", selection: "寻找值得保留的片段", organize: "整理章节和大纲",
  editing: "调整剪辑顺序", saving: "保存本轮进度", waiting: "等你确认剪辑方案",
  retry: "这次读取没有成功", organized: "文稿整理已保存", edited: "剪辑改动已保存",
  done: "已完成本轮工作", failed: "本轮操作未完成，请查看 Codex", aborted: "本轮工作已停止",
};

function describe({ stage, count, position, total }: CodexWork) {
  if (stage === "quotes") return `已标记 ${count} 条金句`;
  if (position != null && total != null && (stage === "page" || stage === "read")) {
    return `本批已读 ${position.toLocaleString("zh-CN")} / ${total.toLocaleString("zh-CN")} 字`;
  }
  if (stage === "read" || stage === "page") {
    return count == null ? "已查阅文稿" : `本次读取 ${count.toLocaleString("zh-CN")} 字`;
  }
  return messages[stage];
}

export function useCodexWork(desktop: boolean, setNotice: Dispatch<SetStateAction<IntakeNotice | undefined>>) {
  const [finishedAt, setFinishedAt] = useState(0);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let expiry: number | undefined;
    let current = "";
    let headline: string | undefined;
    let phase: string | undefined;
    let lastAt = 0;
    const retired = new Set<string>();
    const subscription = listenForCodexWork(work => {
      const action = describe(work);
      const terminal = ["done", "failed", "waiting", "aborted"].includes(work.stage);
      const working = !terminal && (work.live || !["read", "prepared"].includes(work.stage));
      const lifetime = working ? (work.live ? 3600000 : 180000) : 4200;
      const remaining = lifetime - (Date.now() - work.at);
      if (!active || !action || remaining <= 0 || work.at < lastAt || retired.has(work.id)) return;
      lastAt = work.at;
      if (current !== work.id) {
        if (current) retired.add(current);
        if (retired.size > 128) retired.delete(retired.values().next().value!);
        phase = undefined;
        current = work.id;
        headline = undefined;
      }
      if (terminal) { retired.add(work.id); setFinishedAt(work.at); }
      if (["analysis", "selection", "organize", "editing", "saving"].includes(work.stage)) phase = action;
      if (terminal || work.commentary === null) headline = undefined;
      else if (work.commentary) headline = work.commentary;
      const title = working ? headline ?? phase ?? action : action;
      const notice = { id: work.id, codex: true, message: title,
        detail: title !== action ? action : undefined, working, stage: work.stage };
      setNotice(previous => {
        if (previous?.ticket && (previous.working || work.stage === "prepared")) return previous;
        return notice;
      });
      window.clearTimeout(expiry);
      expiry = window.setTimeout(() => setNotice(old => old === notice ? undefined : old),
        work.stage === "done" ? 2000 : remaining);
    });
    return () => {
      active = false;
      window.clearTimeout(expiry);
      void subscription.then(stop => stop(), () => {});
    };
  }, [desktop, setNotice]);
  return finishedAt;
}
