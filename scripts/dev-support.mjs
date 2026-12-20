import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export function desktopPids(output) {
  return output.split(/\r?\n/).flatMap(line => {
    const match = /^\s*(\d+)\s+(?:.*\/)?podcast-desktop\s*$/.exec(line);
    return match ? [Number(match[1])] : [];
  });
}

export function developmentPids(output, target) {
  if (!target) return desktopPids(output);
  const executable = join(target, "debug", "podcast-desktop");
  return output.split(/\r?\n/).flatMap(line => {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match) return [];
    // On macOS ps may report Cargo's path relative to the source directory.
    return [executable, "target/debug/podcast-desktop", "src-tauri/target/debug/podcast-desktop"].includes(match[2])
      ? [Number(match[1])] : [];
  });
}

export async function waitUntil(ready, message, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (!await ready()) {
    if (Date.now() >= deadline) throw new Error(message);
    await sleep(150);
  }
}
