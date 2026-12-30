import { useState } from "react";
import { defaults, toggle, type ProcessingPlan } from "../../../shared/processingPlan";
import "./NewProjectSheet.css";

const labels: Record<keyof ProcessingPlan, string> = {
  transcribe: "语音转写", punctuate: "补标点", align: "字级对齐",
  fillers: "清理口癖", repeats: "清理重复", pauses: "缩短停顿", enhance: "模型辅助识别口癖",
};
const help: Record<keyof ProcessingPlan, string> = {
  transcribe: "将语音转成带时间的文稿",
  punctuate: "自动补充标点，方便阅读",
  align: "定位每个字的声音，支持逐字剪辑",
  fillers: "清理多余的“呃”“嗯”等语气词",
  repeats: "删去结巴和重复的起句",
  pauses: "缩短过长的静音，保留自然间隔",
  enhance: "结合上下文识别口癖，模型不可用时沿用规则",
};
const groups = [
  ["语音处理", ["transcribe", "punctuate", "align"]],
  ["自动精剪", ["fillers", "enhance", "repeats", "pauses"]],
] as const;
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

export function ProcessingOptions({ options, limited, partial, disabled }: {
  options: ReturnType<typeof useProcessingOptions>; limited?: boolean; partial?: boolean; disabled?: boolean;
}) {
  const { value, change } = options;
  return <div className="processing-options">
    {groups.map(([name, keys]) => <fieldset key={name} disabled={disabled}>
      <legend>{name}</legend>
      {keys.map(key => {
        const blocked = limited && name === "自动精剪";
        return <button key={key} type="button" className="new-project-cache-switch"
          role="switch" aria-label={labels[key]} disabled={blocked}
          aria-checked={!blocked && value[key]} onClick={() => change(key)}>
          <span>{labels[key]}<small>{help[key]}</small></span>
          <span className="new-project-switch-track" aria-hidden />
        </button>;
      })}
    </fieldset>)}
    <p>{partial ? "仅精剪单轨和已标记的混音主轨，其他素材只处理语音。" : limited ? "多轨素材需要标记为混音的主轨，当前只处理语音。" :
      value.fillers || value.repeats || value.pauses
        ? "精剪会直接应用，可通过剪辑痕迹或剪前快照恢复。"
        : value.transcribe ? "保留原音，不自动剪辑。" : "仅导入素材，稍后可手动处理。"}</p>
  </div>;
}
