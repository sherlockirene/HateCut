import { remote, request } from "./remoteSession";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

export function chooseWavExport(defaultPath: string) {
  if (remote) return Promise.resolve(defaultPath);
  return save({ defaultPath, filters: [{ name: "WAV", extensions: ["wav"] }] });
}

export function exportTimelineWav(path: string, revision: number, output: string) {
  if (remote) return (async () => {
    const response = await request(path, "export", revision, AbortSignal.timeout(1800000));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = output;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  })();
  return invoke<void>("timeline_export", { path, revision, output });
}

export function exportSourceWave(path: string, assetId: string, revision: number, output: string) {
  return invoke<void>("wave_export", { path, assetId, revision, output });
}
