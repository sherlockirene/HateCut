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
  const windows = desktop && windowsKeyboard(host);
  return {
    desktop,
    appUpdates: mac || windows,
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

export function windowsKeyboard(host = system()) {
  return /Win32|Win64|Windows NT/i.test(host);
}

export function redoShortcut(host = system()) {
  if (windowsKeyboard(host)) return "Ctrl+Y / Ctrl+Shift+Z";
  return shortcut("Z", host) === "⌘Z" ? "⇧⌘Z" : "Ctrl+Shift+Z";
}

export function shortcut(key: string, host = system()) {
  return (/Macintosh|MacIntel|Mac OS X|iPhone|iPad/i.test(host) ? "⌘" : "Ctrl+") + key;
}
