import { invoke, isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import referenceModelLinks from "./referenceModelLinks.json";

export type ComponentId = "sensevoice" | "align" | "vad" | "punctuate" | "runtime" | "media" | "sensevoice-coreml";
type ComponentPlan = { version: string; download: number; bytes: number; required: number; urls: string[] };
export type ComponentItem = {
  actions?: ("install" | "repair" | "remove")[]; dependencies?: string[]; actionBlocked?: string | null;
  available?: ComponentPlan; error?: { code?: string; message: string }; id: ComponentId;
  installed: boolean; borrowed?: boolean; needsRepair?: boolean; removeBlocked?: string | null; version?: string; bytes: number; progress?: { received: number; total: number; phase?: string } };
export type ComponentCatalog = { models: ComponentItem[]; source?: string; removalBusy?: string | null; override: boolean; hasSpeechPreference?: boolean; asrModel?: "sensevoice" | "sensevoice-coreml" | null;
  windowsSpeech?: { installed: boolean; needsRepair?: boolean; download: number; progress?: ComponentItem["progress"] };
  devReuse?: { ready: boolean; issue?: string | null };
  referenceConsent?: { terms: string; accepted: boolean; configured: boolean; dismissed?: boolean } };
type ComponentOperation = "catalog" | "list" | "install" | "repair" | "update" | "remove" | "pause" | "setup" | "accept-reference" | "dismiss-reference";
type Profile = { id: string; name: string; version: string; worker: string; managed: boolean; punctuation: boolean };
export type NativeProfiles = {
  profiles: Profile[];
  current?: string | null;
  automatic?: string;
  nativeReady?: boolean;
  override?: boolean;
  fallback?: boolean;
  coremlUnavailable?: boolean;
  asrSelection?: "apple-coreml" | "onnx-cpu" | null;
  asrReady?: boolean;
  coremlSupported?: boolean;
  onnxInstalled?: boolean;
  python?: { available: boolean; reason?: string; detected?: boolean; pinned?: boolean };
};

export function requestComponent(op: ComponentOperation, id = "", input?: string) {
  return invoke<ComponentCatalog>("component_action", { op, id, input: id === "sensevoice-coreml" ? null : input || null });
}

export function readOrSelectNativeProfiles(id?: string, readyOnly = false) {
  return invoke<NativeProfiles>("component_action", { op: id ? readyOnly ? "activate" : "select" : "profiles",
    id: id ?? "", input: null });
}

export function chooseComponentDirectory(localModels = false) {
  return open({ directory: true, multiple: false, title: localModels ? "选择离线模型目录" : "选择已签名的组件目录" });
}

export { referenceModelLinks };
export type ReferenceModelLink = keyof typeof referenceModelLinks;

export function openNativeReferenceModelLink(id: ReferenceModelLink) {
  return isTauri() ? invoke<void>("open_reference_model_link", { id }) : undefined;
}

export function cleanupComponent(op: "inspect" | "install" | "remove") {
  return invoke<{ installed: boolean; present: boolean; version: string; bytes: number }>(
    "component_action", { op, id: "cleanup", input: null });
}

export function cleanupProgress() {
  return invoke<ComponentItem["progress"] | null>("component_action", { op: "progress", id: "cleanup", input: null });
}
