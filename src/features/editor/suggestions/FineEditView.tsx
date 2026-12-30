import { useState } from "react";
import type { FineSettings } from "../../../platform/suggestions";

const strengths = [
  ["conservative","保守","清理明显的结巴和犹豫音"],
  ["balanced","均衡","清理口癖、结巴和重复起句"],
  ["aggressive","积极","识别更多口癖和相似重录，可能影响语气"],
] as const;

export default function FineEditView({ disabled, analyze, modelReady }: {
  modelReady?: boolean;
  disabled: boolean; analyze: (settings: FineSettings) => void;
}) {
  const [enhance, setEnhance] = useState(false);
  const [cleanup, setCleanup] = useState<FineSettings["cleanup"]>("balanced");
  const [style, choose] = useState<FineSettings["style"]>("natural");
  const [minMs, minimum] = useState(1500);
  const [keepMs, keep] = useState(700);
  const [fillers, setFillers] = useState(true);
  const [repeats, setRepeats] = useState(true);
  const [pauses, setPauses] = useState(true);
  const custom = style === "custom" && pauses;
  const invalid = custom && (!Number.isInteger(minMs) || !Number.isInteger(keepMs) ||
    minMs < 600 || minMs > 10000 || keepMs < 250 || keepMs > minMs - 200);
  const model = cleanup !== "conservative" && fillers;
  const options = { style: pauses ? style : "natural" as const, cleanup, enhance: model && enhance, fillers, repeats, pauses,
    minMs: custom ? minMs : 1500, keepMs: custom ? keepMs : 700 };
  return <div className="fine-edit">
    <div className="fine-level" role="group" aria-label="口语清理强度">
      {strengths.map(([id, name]) => <button key={id} aria-pressed={cleanup === id}
        disabled={disabled} onClick={() => setCleanup(id)}>{name}</button>)}
    </div>
    <p>{[fillers && "口癖", repeats && "重复", pauses && (style === "natural" ? "自然停顿" : style === "compact" ? "紧凑停顿" : "自定停顿"), model && enhance && "模型增强"].filter(Boolean).join(" · ") || "请至少选择一项"}</p>
    <details>
      <summary>调整设置</summary>
      <small>{strengths.find(([id]) => id === cleanup)?.[2]}</small>
      <label>语气词与口癖<input type="checkbox" checked={fillers} onChange={e => setFillers(e.target.checked)} /></label>
      <label>结巴与重录<input type="checkbox" checked={repeats} onChange={e => setRepeats(e.target.checked)} /></label>
      <label>模型辅助识别口癖<input type="checkbox" disabled={!model} checked={model && enhance} onChange={e => setEnhance(e.target.checked)} /></label>
      <small>{model ? (modelReady === false ? "辅助模型不可用，将使用基础规则。" : modelReady ? "主机已安装口癖辅助模型。" : "使用主机的 LLMLingua-2。不可用时使用基础规则。") : "开启语气词与口癖并选择均衡或积极档后可用。"}</small>
      <label>缩短长停顿<input type="checkbox" checked={pauses} onChange={e => setPauses(e.target.checked)} /></label>
      {pauses && <label>节奏<select aria-label="精剪风格" value={style} onChange={e => choose(e.target.value as FineSettings["style"])}>
        <option value="natural">自然 · 1.5 秒留 0.7 秒</option>
        <option value="compact">紧凑 · 1 秒留 0.45 秒</option>
        <option value="custom">自定义停顿</option>
      </select></label>}
      {custom && <>
        <label>超过（毫秒）<input type="number" min={600} max={10000} value={minMs || ""} onChange={e => minimum(Number(e.target.value))}/></label>
        <label>保留（毫秒）<input type="number" min={250} max={minMs - 200} value={keepMs || ""} onChange={e => keep(Number(e.target.value))}/></label>
      </>}
      {invalid && <small role="alert">阈值 600～10000 毫秒，至少保留 250 毫秒，缩短量至少 200 毫秒。</small>}
    </details>
    <footer><small>直接应用，保留原音和剪前快照。</small>
      <button disabled={disabled || invalid || !(fillers || repeats || pauses)} className="fine-primary"
        onClick={() => analyze(options)}>开始精剪</button></footer>
  </div>;
}
