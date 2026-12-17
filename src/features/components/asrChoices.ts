import type { ComponentCatalog, ComponentItem, NativeProfiles } from "../../platform/nativeComponents";

export const asrProfiles = {
  sensevoice: "onnx-cpu",
  "sensevoice-coreml": "apple-coreml",
} as const;

export type AsrId = keyof typeof asrProfiles;

export function isAsr(id: ComponentItem["id"]): id is AsrId {
  return id === "sensevoice" || id === "sensevoice-coreml";
}

export function asrPresentation(
  item: Pick<ComponentItem, "installed" | "needsRepair"> & { id: AsrId },
  preferred?: ComponentCatalog["asrModel"],
  profiles?: NativeProfiles,
) {
  if (item.needsRepair || (item.installed && item.id === "sensevoice-coreml" && profiles?.coremlUnavailable)) {
    return { state: "需要校验修复", action: null };
  }
  const selected = asrProfiles[item.id] === profiles?.asrSelection || (!profiles?.asrSelection && item.id === preferred);
  const otherProfile = profiles?.current === "python" || profiles?.profiles?.some(
    profile => !profile.managed && profile.id === profiles.current && profile.id !== "apple-coreml",
  );
  const adjustable = !profiles?.override && preferred !== null;
  if (item.installed) {
    const current = !otherProfile && !profiles?.override && selected && profiles?.asrReady === true;
    return { state: current ? "在用" : "已安装",
      action: adjustable && ((!selected && preferred !== undefined) || otherProfile) ? "启用" : null };
  }
  return { state: selected ? "预选 · 待安装" : "未安装",
    action: adjustable && !selected && preferred !== undefined ? "安装并启用" : "安装" };
}
