import { SlidersHorizontal } from "lucide-react";
import type { NativeProfiles, WindowsInference } from "../../platform/nativeComponents";

export type { NativeProfiles } from "../../platform/nativeComponents";

export function NativeProfileControl({ data, busy, onChange, inference, advanced = false }: {
  data: NativeProfiles;
  busy: boolean;
  advanced?: boolean;
  inference?: WindowsInference;
  onChange: (id: string) => void;
}) {
  const items = [...new Map((data.profiles ?? []).map(item => [item.id, item])).values()];
  const current = items.find(item => item.id === data.current);
  const python = data.python;
  const apple = data.coremlSupported === true && !advanced;
  const selected = inference ? inference.device : data.current === "python" ? "python" :
    current && !current.managed ? current.id : apple ? data.asrSelection ?? "onnx-cpu" : "auto";
  const choices = items.filter(item => (!advanced || item.id !== "apple-coreml") &&
    (!apple || (!item.managed && item.id !== "apple-coreml"))).map(item => ({
    id: item.managed ? "auto" : item.id,
    disabled: false,
    label: item.name + " · " + item.version + (item.id === "apple-coreml" ? "" : " · " + item.id.slice(0, 8)) + (item.managed ? "（默认）" : ""),
  }));
  if (inference) {
    choices.splice(0, choices.length,
      { id: "auto", disabled: false, label: "自动选择" },
      { id: "directml", disabled: false, label: "优先 GPU · DirectML" },
      { id: "onnx-cpu", disabled: false, label: "仅 CPU" });
  } else if (apple) {
    const coremlReady = items.some(item => item.id === "apple-coreml");
    choices.unshift(
      { id: "apple-coreml", disabled: !coremlReady, label: "Apple 芯片 · Core ML" + (coremlReady ? "" : "（待安装）") },
      { id: "onnx-cpu", disabled: false, label: "ONNX CPU" + (data.onnxInstalled ? "" : "（待安装）") },
    );
  } else if (data.automatic && !items.some(item => item.managed) && (data.nativeReady !== false || selected === "auto")) {
    choices.unshift({ id: "auto", disabled: false, label: data.automatic.split(" · ").slice(0, 2).join(" · ") });
  }
  if (python?.available) choices.push({ id: "python", disabled: false, label: "Python" });
  const hasCurrent = choices.some(item => item.id === selected);
  const canChoose = !data.override && choices.length > 1;
  const value = data.override ? "指定配置" : choices.find(item => item.id === selected)?.label ?? "自动";
  const note = data.override ? "指定的语音配置优先，不能切换。"
    : inference ? (selected === "auto" ? "自动尝试专用显存至少 1 GB 的 GPU，失败时使用 CPU。" :
      selected === "directml" ? "允许使用集成显卡，失败时使用 CPU。" : "转写和对齐仅使用 CPU。")
    : apple && data.asrReady === false ? (selected === "apple-coreml"
      ? "请安装 Apple 芯片转写模型；不会自动下载 ONNX CPU 转写。"
      : "请安装所选 ONNX CPU 转写模型，或切换已安装的后端。")
    : data.coremlUnavailable ? "所选加速模型不可用。请重新安装，或手动切回 ONNX CPU。"
    : data.fallback ? (data.automatic || data.current ? "所选后端不可用，已回退至自动配置。" : "所选后端不可用。") +
      (python?.pinned ? python.reason ?? "" : "")
    : python?.detected !== false && python?.reason ? python.reason
    : selected === "python" ? "使用本机语音环境，下方管理原生组件。"
    : current?.id === "apple-coreml" ? "仅加速后续转写；语音检测、字级对齐和标点不变。"
    : current && !current.managed ? "使用独立方案，下方管理默认组件。"
    : canChoose ? "切换后用于后续任务。" : "";
  if (!choices.length && !note) return null;
  const title = inference ? "推理设备" : advanced ? "自定义语音配置" : "推理后端";
  return <div className="component-engine">
    <div className="component-name">
      <SlidersHorizontal size={18} aria-hidden />
      <div><strong>{title}</strong>{note && <small>{note}</small>}
        {inference && <small>上次转写 · {inference.transcribe || "暂无记录"}</small>}
        {inference && <small>上次对齐 · {inference.align || "暂无记录"}</small>}
      </div>
    </div>
    <div className="component-actions">
      {canChoose ? <select aria-label={title} disabled={busy}
        value={hasCurrent ? selected : ""} onChange={event => {
          const next = choices.find(item => item.id === event.currentTarget.value);
          if (next && !next.disabled) onChange(next.id);
        }}>
        {!hasCurrent && <option value="" disabled>自动 · 当前配置</option>}
        {choices.map(item => <option key={item.id} value={item.id} disabled={item.disabled}>{item.label}</option>)}
      </select> : <span>{value}</span>}
      {!data.override && (data.fallback || (!apple && (data.coremlUnavailable || (selected !== "auto" && !choices.some(item => item.id === "auto") && (python?.pinned || current))))) &&
        <button type="button" disabled={busy} onClick={() => onChange("auto")}>恢复自动</button>}
    </div>
  </div>;
}
