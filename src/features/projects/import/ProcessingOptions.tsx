import { useState } from "react";
import { defaults, toggle, type ProcessingPlan } from "./processingPlan";
import "./NewProjectSheet.css";

const labels: Record<keyof ProcessingPlan, string> = {
  transcribe: "语音转写", punctuate: "补标点", align: "字级对齐",
  fillers: "清理口癖", repeats: "清理重复", pauses: "缩短停顿", enhance: "模型辅助识别口癖",
};
const preference = "hatecut.import.processing.v1";
export function useProcessingOptions() {
  const [value, set] = useState<ProcessingPlan>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(preference) ?? "null");
      if (stored && Object.keys(labels).every(key => typeof stored[key] === "boolean")) return stored;
    } catch { /* Private browsing may block storage. */ }
    return defaults;
  });
  return { value, change(key: keyof ProcessingPlan) {
    const next = toggle(value, key);
    set(next);
    try { localStorage.setItem(preference, JSON.stringify(next)); } catch { /* Session only. */ }
  }};
}

export function ProcessingOptions({ options, limited, disabled }: {
  options: ReturnType<typeof useProcessingOptions>; limited?: boolean; disabled?: boolean;
}) {
  const { value, change } = options;
  return <fieldset className="processing-options" disabled={disabled}>
    <legend>导入后处理</legend>
    <div>{(Object.keys(labels) as (keyof ProcessingPlan)[]).map(key => {
      const blocked = limited && !["transcribe", "punctuate", "align"].includes(key);
      return <button key={key} type="button" className="new-project-cache-switch"
        role="switch" disabled={blocked} aria-checked={!blocked && value[key]} onClick={() => change(key)}>
        {labels[key]}<span className="new-project-switch-track" aria-hidden />
      </button>;
    })}</div>
    <p>{limited ? "多轨素材仅处理语音，暂不自动精剪。" :
      value.fillers || value.repeats || value.pauses
        ? "对齐后直接精剪，保留剪前快照。辅助模型不可用时沿用规则。"
        : value.transcribe ? "保留原音，不自动剪辑。" : "仅导入素材，稍后可手动处理。"}</p>
  </fieldset>;
}
