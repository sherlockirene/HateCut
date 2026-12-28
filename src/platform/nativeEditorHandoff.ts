import { invoke, isTauri } from "@tauri-apps/api/core";

type Channel = "development" | "release";
export type IntegrationStatus = {
  channel: Channel;
  connected: boolean;
  compatible: boolean;
  needsSync: boolean;
  cli: { state: "current" | "missing" | "modified" | "outdated" | "unverified"; installedVersion: string | null; bundledVersion: string | null };
  media: "current" | "missing" | "modified" | "outdated" | "unverified" | "external";
  speechWorker: "current" | "external" | "mismatch" | "unverified";
  skill: SkillVersionStatus;
};

export function readCodexIntegration() {
  return invoke<IntegrationStatus>("codex_integration_status");
}

export type SkillVersionStatus = {
  channel?: Channel;
  upgradeNote?: string;
  state: "missing" | "current" | "update" | "unrecorded" | "modified" | "newer";
  installedVersion?: string | null;
  bundledVersion: string;
  canOpen: boolean;
  canMigrate?: boolean;
  ticket: string;
};

export type SkillVersionRestore = { status: SkillVersionStatus; backupPath: string };

export async function guideSkillName() {
  if (!isTauri()) return "$podcast-edit";
  const { channel } = await readEditorSkillVersion();
  return channel === "development" ? "$podcast-edit-dev" : "$podcast-edit";
}

export function prepareCodexIntegration() {
  return invoke<SkillVersionStatus>("prepare_codex_integration");
}

export function readEditorSkillVersion() {
  return invoke<SkillVersionStatus>("codex_skill_status");
}

export function openEditorSkill() {
  return invoke<void>("open_codex_skill");
}

export function restoreEditorSkill(ticket: string) {
  return invoke<SkillVersionRestore>("restore_codex_skill", { ticket });
}

export function connectEditorSkill(ticket?: string) {
  return ticket === undefined ? invoke<IntegrationStatus>("connect_codex")
    : invoke<IntegrationStatus>("connect_codex", { ticket });
}

export function copyEditorHandoff(path: string) {
  return invoke<void>("copy_codex_handoff", { path });
}

export const writeGuidePrompt = writeClipboardText;

export function writeClipboardText(text: string) {
  // The native App already includes the clipboard plugin. Guide samples need
  // write access only, and never have to read the clipboard or the project path.
  return isTauri() ? invoke<void>("plugin:clipboard-manager|write_text", { text }) : navigator.clipboard.writeText(text);
}


export const readCodexForeground = () => invoke<boolean>("codex_foreground");
export const writeCodexForeground = (enabled: boolean) => invoke<boolean>("codex_foreground", { enabled });

export const codexUpdates = (enabled?: boolean) =>
  invoke<boolean>("codex_updates", enabled === undefined ? undefined : { enabled });

export const codexFollow = (enabled?: boolean) =>
  invoke<boolean>("codex_follow", enabled === undefined ? undefined : { enabled });
