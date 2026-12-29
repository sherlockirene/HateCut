import { remote, request } from "./remoteSession";
import { invoke } from "@tauri-apps/api/core";

export type RemoteDevice = {
  id: string; name: string; online: boolean; editing: boolean; connected: number; last: number;
};
export type DeviceOperation = "invite" | "cancel" | "revoke";
export function manageRemoteDevice(op: DeviceOperation, id?: string) {
  return invoke<RemoteLink>("remote_device", { op, id });
}
export type RemoteLink = {
  devices?: RemoteDevice[]; invitation?: number;
  quick?: boolean; reconnecting?: boolean;
  url: string; fingerprint: string; qr: string; paired: boolean; changed: boolean; imported: string[];
  path: string; projects: string[]; remaining: number; online: boolean;
};
export function startRemote(path: string, lan: boolean, tunnel: string, address?: string, projects: string[] = [], quick = false) {
  return invoke<RemoteLink>("remote_start", { path, lan, tunnel, address, projects, ...(quick && { quick }) });
}
export type NetworkComponent = { version: string; bytes: number; installed: boolean; present: boolean };
export function cloudflareComponent(op: "status" | "install" | "remove") {
  return invoke<NetworkComponent>("cloudflare_component", { op });
}

export function stopRemote() {
  return invoke<void>("remote_stop");
}
export function remoteStatus() {
  return invoke<RemoteLink | null>("remote_status");
}
export function remoteAddresses() {
  return invoke<string[]>("remote_addresses");
}

export async function editLease(path: string, action: "check" | "take" | "release") {
  if (remote) return (await request(path, "lease", action, AbortSignal.timeout(4500))).text();
  return invoke<string>("remote_lease", { path, action });
}

export type NetworkActivity = {
  phase: "check" | "download" | "verify" | "register" | "probe" | "retry";
  total: number; received: number; speed: number; quick: boolean;
};
export function networkProgress() {
  return invoke<NetworkActivity | null>("cloudflare_progress");
}
