import { useState } from "react";
import type { FineSettings } from "../../../platform/suggestions";

export default function FineEditView({ disabled, smooth, analyze, toggle }: {
  disabled: boolean; smooth: boolean; analyze: (settings: FineSettings) => void; toggle: () => void;
}) {
  const [style, choose] = useState<FineSettings["style"]>("natural");
  const [minMs, minimum] = useState(1500);
  const [keepMs, keep] = useState(700);
  const custom = style === "custom";
  const invalid = custom && (!Number.isInteger(minMs) || !Number.isInteger(keepMs) ||
    minMs < 600 || minMs > 10000 || keepMs < 250 || keepMs > minMs - 200);
  return <details className="fine-edit">
    <summary>自动精剪与剪口平滑</summary>
    <small>查找重复起句、口水词和长停顿。只生成建议，每次最多 100 条。</small>
    <div>
      <select aria-label="精剪风格" value={style} disabled={disabled}
        onChange={e => choose(e.target.value as FineSettings["style"])}>
        <option value="natural">自然 · 1.5 秒留 0.7 秒</option>
        <option value="compact">紧凑 · 1 秒留 0.45 秒</option>
        <option value="custom">自定义停顿</option>
      </select>
      <button disabled={disabled || invalid} className="confirm-change"
        onClick={() => analyze({ style, minMs: custom ? minMs : 1500, keepMs: custom ? keepMs : 700 })}>开始分析</button>
    </div>
    {custom && <div>
      <label>超过 <input type="number" min={600} max={10000} value={minMs || ""} disabled={disabled}
        onChange={e => minimum(Number(e.target.value))}/> 毫秒</label>
      <label>保留 <input type="number" min={250} max={minMs - 200} value={keepMs || ""} disabled={disabled}
        onChange={e => keep(Number(e.target.value))}/> 毫秒</label>
    </div>}
    {invalid && <small>阈值 600～10000 毫秒，至少保留 250 毫秒，缩短量至少 200 毫秒。</small>}
    <label><input type="checkbox" checked={smooth} disabled={disabled} onChange={toggle}/>剪口平滑</label>
    <small>立即应用于本工程试听和导出。剪口两侧各淡化 3 毫秒，时长不变，可撤销。</small>
  </details>;
}
