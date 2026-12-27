import { invoke, isTauri } from "@tauri-apps/api/core";

export type SkillVersionStatus = {
  state: "missing" | "current" | "update" | "unrecorded" | "modified" | "newer";
  installedVersion?: string | null;
  bundledVersion: string;
  canOpen: boolean;
  canMigrate?: boolean;
  ticket: string;
};

export type SkillVersionRestore = { status: SkillVersionStatus; backupPath: string };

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
  return ticket === undefined ? invoke<{ connected: boolean }>("connect_codex")
    : invoke<{ connected: boolean }>("connect_codex", { ticket });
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
