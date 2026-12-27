import { clearBrowserAudio } from "./browserPlayback";
import { remote } from "./remoteSession";
import { documents } from "./editorTransport";
import { invoke } from "@tauri-apps/api/core";

export function openProjectAudio(path: string) {
  if (remote) return Promise.resolve(1);
  return invoke<number>("project_audio", { path, action: { op: "open" } });
}

export function projectAudioBusy(path: string, session: number) {
  if (remote) return Promise.resolve(false);
  return invoke<boolean>("project_audio", { path, action: { op: "busy", session } });
}

export function leaveProjectAudio(path: string, session: number, pause: boolean) {
  if (remote) { documents.delete(path); clearBrowserAudio(); return Promise.resolve(); }
  return invoke<void>("project_audio", { path, action: { op: "leave", session, pause } });
}
