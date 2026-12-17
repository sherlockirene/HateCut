import { asrPresentation } from "./asrChoices";
import { NativeProfileControl, type NativeProfiles } from "./NativeProfileControl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import ComponentManager, { modelQueue, speechReady } from "./ComponentManager";

test.each([true, false])("首次和日常使用相同模型行 %s", suggest => {
  const html = renderToStaticMarkup(<ComponentManager suggest={suggest} />);
  for (const name of ["语音识别","字级对齐","语音检测","智能标点","FFmpeg","运行库","一键安装","来源","模型详情"]) expect(html).toContain(name);
  expect(html.match(/class="component-row"/g)).toHaveLength(6);
  expect(html).not.toMatch(/checkbox|同时安装/);
});

test("批量安装只补缺项，健康的组件不会进入修复队列", () => {
  expect(modelQueue("punctuate", [])).toEqual(["runtime","punctuate"]);
  expect(modelQueue("vad", ["runtime"])).toEqual(["vad"]);
  expect(modelQueue("all", ["runtime","sensevoice","vad"])).toEqual(["align","punctuate"]);
  expect(modelQueue("all", ["runtime","sensevoice","align","vad","punctuate"])).toEqual([]);
});

test("基础语音就绪不等待标点或 FFmpeg", () => {
  expect(speechReady(["runtime", "sensevoice", "align", "vad"])).toBe(true);
  expect(speechReady(["runtime", "sensevoice", "align", "punctuate"])).toBe(false);
});

const profile = { id: "a".repeat(64), name: "原生 ONNX · CPU", version: "1.0.4", worker: "31ddc3a6", managed: true, punctuation: true };
const second = { ...profile, id: "b".repeat(64), version: "1.0.5", managed: false, punctuation: false };
function control(data: Partial<NativeProfiles>, busy = false) {
  return renderToStaticMarkup(<NativeProfileControl data={{ profiles: [profile], current: profile.id, ...data }}
    busy={busy} onChange={() => {}} />);
}

test("仅在有至少两个独立可用原生方案时提供选择，优先显式配置", () => {
  expect(control({})).not.toContain("<select");
  expect(control({ profiles: [profile, profile] })).not.toContain("<select");
  const custom = control({ override: true, profiles: [profile, second] });
  expect(custom).not.toContain("<select");
  expect(custom).toContain("指定的语音配置");
  const choices = control({ profiles: [profile, second] });
  expect(choices).toContain('aria-label="推理后端"');
  expect(choices.match(/<option /g)).toHaveLength(2);
  expect(choices).toContain("1.0.4");
  expect(choices).toContain("1.0.5");
  expect(choices).not.toMatch(/Core ML|Python/);
  expect(control({ profiles:[profile,second] }, true)).toMatch(/<select[^>]*disabled/);
});

test("首选项失效时说明回退，不假称已切换", () => {
  const page = control({ fallback: true, profiles: [profile] });
  expect(page).toContain("不可用");
  expect(page).toContain("恢复自动");
  expect(page).not.toContain("<select");
});

test("推理后端使用组件列表内的选择行，不把 Python 算成原生套件", () => {
  const python = { available: true };
  const choices = control({ profiles: [], current: "python", automatic: "原生 ONNX · CPU · 1.0.4", python });
  expect(choices).toContain("推理后端");
  expect(choices).toContain('aria-label="推理后端"');
  expect(choices).not.toMatch(/原生语音方案|component-profiles|Core ML/);
  expect(choices).toContain('value="python" selected=""');
  expect(choices).toContain("原生 ONNX");
  expect(choices.match(/<option /g)).toHaveLength(2);
  const absent = control({ python: { available: false, reason: "Python 对齐模型不可用" } });
  expect(absent).not.toContain("<select");
  expect(absent).toContain("Python 对齐模型不可用");
  const overridden = control({ override: true, python });
  expect(overridden).not.toContain("<select");
  expect(overridden).toContain("指定");
});

test("未分发加速程序的旧构建保留原生后端展示", () => {
  const accelerated = { ...profile, id: "apple-coreml", name: "Apple 芯片加速 · Core ML", managed: false };
  expect(modelQueue("all", [])).not.toContain("sensevoice-coreml");
  expect(modelQueue("sensevoice-coreml", [])).toEqual(["sensevoice-coreml"]);
  expect(control({ profiles: [profile, accelerated] })).toContain('value="auto" selected=""');
  const selected = control({ profiles: [profile, accelerated], current: accelerated.id });
  expect(selected).toContain('value="apple-coreml" selected=""');
  expect(selected).toContain("仅加速后续转写");
  const broken = control({ current: "apple-coreml", coremlUnavailable: true });
  expect(broken).toContain("手动切回 ONNX CPU");
  expect(broken).not.toContain("已回退");
});

test("Apple Silicon recommended setup includes only Core ML ASR and shared components", () => {
  expect(modelQueue("all", [], "sensevoice-coreml")).toEqual(
    ["runtime", "sensevoice-coreml", "align", "vad", "punctuate"]);
  expect(modelQueue("all", ["runtime"], "sensevoice")).toEqual(
    ["sensevoice", "align", "vad", "punctuate"]);
  expect(speechReady(["runtime", "sensevoice-coreml", "align", "vad"], "sensevoice-coreml")).toBe(true);
  expect(speechReady(["runtime", "sensevoice-coreml", "align", "vad"], "sensevoice")).toBe(false);
});

test("Apple 芯片新装预选 Core ML；只有已明确选 CPU 才提示下载 ONNX", () => {
  const start = { profiles: [], current: null, coremlSupported: true, onnxInstalled: false, asrReady: false };
  const fresh = control({ ...start, asrSelection: "apple-coreml" });
  expect(fresh).toContain('value="apple-coreml" disabled="" selected=""');
  expect(fresh).toContain("不会自动下载 ONNX CPU 转写");
  const chosen = control({ ...start, asrSelection: "onnx-cpu" });
  expect(chosen).toContain('value="onnx-cpu" selected=""');
  expect(chosen).toContain("请安装所选 ONNX CPU 转写模型");
  const existing = control({ coremlSupported: true, onnxInstalled: true, asrReady: true,
    asrSelection: "onnx-cpu", profiles: [profile] });
  expect(existing).toContain('value="onnx-cpu" selected=""');
  expect(existing).not.toContain("ONNX CPU（待安装）");
  expect(existing).toContain('value="apple-coreml" disabled=""');
  expect(modelQueue("all", ["runtime","sensevoice","align","vad","punctuate"], "sensevoice")).toEqual([]);
  expect(modelQueue("all", ["runtime","sensevoice","align","vad","punctuate"], "sensevoice-coreml")).toEqual(["sensevoice-coreml"]);
});

test("每个转写选项区分实际在用、已安装可启用、预选待下载", () => {
  const onnx = { id: "sensevoice", installed: true } as const;
  const coreml = { id: "sensevoice-coreml", installed: false } as const;
  expect(asrPresentation(onnx, "sensevoice", { profiles: [], current: null,
    asrSelection: "onnx-cpu", asrReady: true, onnxInstalled: true })).toEqual({ state: "在用", action: null });
  expect(asrPresentation(coreml, "sensevoice")).toEqual({ state: "未安装", action: "安装并启用" });
  expect(asrPresentation(coreml, "sensevoice-coreml")).toEqual({ state: "预选 · 待安装", action: "安装" });
  expect(asrPresentation({ ...coreml, installed: true }, "sensevoice")).toEqual({ state: "已安装", action: "启用" });
  expect(asrPresentation({ ...coreml, installed: true }, "sensevoice-coreml", {
    profiles: [], asrSelection: "apple-coreml", asrReady: false, coremlUnavailable: true,
  })).toEqual({ state: "需要校验修复", action: null });
  expect(asrPresentation(onnx, "sensevoice", { profiles: [], override: true })).toEqual({ state: "已安装", action: null });
});
