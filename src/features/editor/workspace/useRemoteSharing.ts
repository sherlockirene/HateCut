import { useEffect, useRef, useState } from "react";
import { remoteStatus, startRemote, stopRemote, type RemoteLink } from "../../../platform/nativeRemote";
import { readRecentProjects, rememberRecentSource, sourcePrefix } from "../../projects/recent/recentProjects";
import { projectName } from "../../projects/projectFiles";

export type SharingOptions = {
  path: string; projects: string[]; lan: boolean; address?: string; tunnel: string;
};

export function previousOptions(link: RemoteLink): SharingOptions {
  const url = new URL(link.url);
  const lan = Boolean(link.fingerprint);
  return {
    path: link.path, projects: [...new Set([...link.projects, ...link.imported])],
    lan, address: lan ? url.hostname : undefined,
    tunnel: !lan && url.protocol === "https:" ? url.origin : "",
  };
}

export function useRemoteSharing(onChange: () => Promise<void>) {
  const [link, setLink] = useState<RemoteLink | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState(false);
  const refresh = useRef(onChange);
  refresh.current = onChange;
  const generation = useRef(0);
  const needsRefresh = useRef(false);
  const active = Boolean(link && link.remaining > 0);
  const poll = !busy && (active || syncError);
  useEffect(() => {
    let alive = true;
    let checking = false;

    async function check() {
      if (checking) return;
      checking = true;
      const version = generation.current;
      try {
        const next = await remoteStatus();
        if (!alive || version !== generation.current) return;

        setLink(old => next ?? (old && { ...old, remaining: 0, online: false }));
        needsRefresh.current ||= Boolean(next?.changed);
        for (const file of next?.imported ?? []) {
          if (!readRecentProjects().some(entry => entry.id === sourcePrefix + file)) {
            rememberRecentSource(file, projectName(file));
            needsRefresh.current = true;
          }
        }
        if (needsRefresh.current) {
          await refresh.current();
          needsRefresh.current = false;
        }
        if (alive && version === generation.current) setSyncError(false);
      } catch {
        if (alive && version === generation.current) setSyncError(true);
      } finally {
        if (alive && version === generation.current) setBusy(false);
        checking = false;
      }
    }
    if (busy && !generation.current) void check();
    const timer = poll ? setInterval(() => void check(), 2000) : undefined;
    return () => { alive = false; clearInterval(timer); };
  }, [busy, poll]);

  async function change(options?: SharingOptions) {
    generation.current++;
    setBusy(true);
    setError("");
    try {
      if (link) {
        await stopRemote();
        setLink(options ? { ...link, remaining: 0, online: false } : null);
      }
      if (options) {
        const { path, projects, lan, tunnel, address } = options;
        setLink(await startRemote(path, lan, tunnel, address, projects));
      }
      setSyncError(false);
    } catch (e) {
      setError((e as Error)?.message || "无法更改共享，请检查项目、网络地址和端口。");
    } finally {
      setBusy(false);
    }
  }
  const state = error || syncError ? "error" : !link ? "idle" : !active ? "expired"
    : !link.paired ? "waiting" : link.online ? "online" : "paired";
  return { link, busy, state, change, error: error || (syncError ? "正在重试同步共享状态…" : "") } as const;
}
