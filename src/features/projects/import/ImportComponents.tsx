import { useContext, useEffect, useState } from "react";
import { HostContext } from "../../../platform/hostCapabilities";
import { requestComponent, type ComponentCatalog } from "../../../platform/nativeComponents";
import ComponentManager from "../../components/ComponentManager";
import type { ProcessingPlan } from "../../../shared/processingPlan";

// Installation stays in ComponentManager, including Windows setup and consent.
export function ImportComponents({ plan }: { plan: ProcessingPlan }) {
  const desktop = useContext(HostContext)?.desktop;
  const [catalog, set] = useState<ComponentCatalog>();
  useEffect(() => {
    if (!desktop || !plan.transcribe) return;
    let closed = false;
    const check = () => {
      void requestComponent("list").then(value => {
        if (!closed) set(value);
      }).catch(() => { /* The existing worker reports configuration errors. */ });
    };
    check();
    window.addEventListener("podcast-components-changed", check);
    return () => { closed = true; window.removeEventListener("podcast-components-changed", check); };
  }, [desktop, plan.transcribe]);
  if (!plan.transcribe || !catalog || catalog.override || catalog.devReuse) return null;
  const required = new Set(["runtime", catalog.asrModel ?? "sensevoice"]);
  if (plan.align) required.add("align");
  if (plan.punctuate) required.add("punctuate");
  if (plan.fillers || plan.repeats || plan.pauses) required.add("vad");
  const missing = catalog.windowsSpeech ? !catalog.windowsSpeech.installed || catalog.windowsSpeech.needsRepair :
    catalog.models.some(item => required.has(item.id) && (!item.installed || item.needsRepair));
  return missing ? <div className="import-components">部分语音组件未就绪 <ComponentManager /></div> : null;
}
