import { remote, request } from "./remoteSession";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

export function chooseWavExport(defaultPath: string) {
  if (remote) return Promise.resolve(defaultPath);
  return save({ defaultPath, filters: [{ name: "WAV", extensions: ["wav"] }] });
}

export function exportTimelineWav(path: string, revision: number, output: string) {
  if (remote) return (async () => {
    const picker = (window as Window & {
      showSaveFilePicker?(options: { suggestedName: string }): Promise<FileSystemFileHandle>;
    }).showSaveFilePicker;
    let file: FileSystemFileHandle | undefined;
    try { file = await picker?.call(window, { suggestedName: output }); }
    catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      throw error;
    }
    const response = await request(path, file ? "export" : "download", revision, AbortSignal.timeout(1800000));
    if (file) {
      if (!response.body) throw Error("导出音频为空。");
      await response.body.pipeTo(await file.createWritable());
      return;
    }
    const link = document.createElement("a");
    link.href = "/download/" + encodeURIComponent(await response.text());
    link.download = output;
    link.click();

  })();
  return invoke<void>("timeline_export", { path, revision, output });
}

export function exportSourceWave(path: string, assetId: string, revision: number, output: string) {
  return invoke<void>("wave_export", { path, assetId, revision, output });
}
