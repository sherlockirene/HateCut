import { createContext } from "react";

function system() {
  if (typeof navigator === "undefined") return "";
  return [navigator.platform, navigator.userAgent].join(" ");
}

// These hints only choose visible controls. Rust still authorizes each request.
export function hostCapabilities(native: boolean, host = system()) {
  const mobile = /Android|iPhone|iPad|iPod|Mobile\//i.test(host);
  const desktop = native && !mobile;
  const mac = desktop && /Macintosh|MacIntel|Mac OS X/i.test(host);
  const windows = desktop && /Win32|Win64|Windows NT/i.test(host);
  return {
    desktop,
    appUpdates: mac,
    foreground: mac || windows,
    managedSpeech: mac || windows,
    referenceModels: mac,
    storageUninstall: mac,
    storageCleanup: mac || windows,
    trash: mac || windows,
    trashName: windows ? "回收站" : "废纸篓",
  };
}

export const HostContext = createContext<ReturnType<typeof hostCapabilities> | undefined>(undefined);

export function shortcut(key: string, host = system()) {
  return (/Macintosh|MacIntel|Mac OS X|iPhone|iPad/i.test(host) ? "⌘" : "Ctrl+") + key;
}
