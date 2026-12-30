import { useContext, useEffect, useState } from "react";
import { readSpeechModels } from "../../../platform/nativeSpeechWorker";
import type { SpeechModels } from "../../../shared/speechQueue";
import { HostContext } from "../../../platform/hostCapabilities";
import { requestComponent, type ComponentCatalog } from "../../../platform/nativeComponents";
import ComponentManager from "../../components/ComponentManager";
import type { ProcessingPlan } from "../../../shared/processingPlan";

// Installation stays in ComponentManager, including Windows setup and consent.
export function ImportComponents({ plan }: { plan: ProcessingPlan }) {
  const desktop = useContext(HostContext)?.desktop;
  const [runtime, setRuntime] = useState<SpeechModels | null>();
  const [catalog, set] = useState<ComponentCatalog>();
  useEffect(() => {
    if (!desktop || !plan.transcribe) return;
    let closed = false;
    const check = () => {
      void readSpeechModels("").then(value => {
        if (!closed) setRuntime(value);
      }).catch(() => { if (!closed) setRuntime(null); });
      void requestComponent("list").then(value => {
        if (!closed) set(value);
      }).catch(() => { /* The existing worker reports configuration errors. */ });
    };
    check();
    window.addEventListener("podcast-components-changed", check);
    return () => { closed = true; window.removeEventListener("podcast-components-changed", check); };
  }, [desktop, plan.transcribe]);
  if (!plan.transcribe || !desktop) return null;
  if (catalog?.override || catalog?.devReuse || !catalog) {
    const check = runtime?.executable;
    const missing = runtime === null || (check && (!check.transcribe || (plan.align && !check.align) || (plan.punctuate && !check.punctuate)));
    const unavailable = runtime?.fineReady === false && (plan.fillers || plan.repeats || plan.pauses);
    return missing || unavailable ? <p role="status">{missing
      ? "部分语音程序不可用，请检查主机组件或自定义程序路径。可以先导入，稍后补处理。"
      : "当前语音配置不支持自动精剪，仍可转写。"}</p> : null;
  }
  const required = new Set(["runtime", catalog.asrModel ?? "sensevoice"]);
  if (plan.align) required.add("align");
  if (plan.punctuate) required.add("punctuate");
  if (plan.fillers || plan.repeats || plan.pauses) required.add("vad");
  const missing = catalog.windowsSpeech ? !catalog.windowsSpeech.installed || catalog.windowsSpeech.needsRepair :
    catalog.models.some(item => required.has(item.id) && (!item.installed || item.needsRepair));
  return missing ? <div className="import-components">部分语音组件未就绪 <ComponentManager /></div> : null;
}
