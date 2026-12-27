import { invoke } from "@tauri-apps/api/core";

export type RemoteLink = { url: string; fingerprint: string; qr: string; paired: boolean; changed: boolean; imported: string | null };
export function startRemote(path: string, lan: boolean, tunnel: string) {
  return invoke<RemoteLink>("remote_start", { path, lan, tunnel });
}
export function stopRemote() {
  return invoke<void>("remote_stop");
}
export function remoteStatus() {
  return invoke<RemoteLink | null>("remote_status");
}
