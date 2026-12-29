import { useEffect, useRef, useState } from "react";
import { manageRemoteDevice, type DeviceOperation, remoteStatus, startRemote, stopRemote, type RemoteLink } from "../../../platform/nativeRemote";
import { readRecentProjects, rememberRecentSource, sourcePrefix } from "../../projects/recent/recentProjects";
import { projectName } from "../../projects/projectFiles";

export type SharingOptions = {
  quick?: boolean; path: string; projects: string[]; lan: boolean; address?: string; tunnel: string;
};

export function previousOptions(link: RemoteLink): SharingOptions {
  const url = new URL(link.url);
  const lan = Boolean(link.fingerprint);
  return {
    path: link.path, projects: [...new Set([...link.projects, ...link.imported])],
    lan, address: lan ? url.hostname : undefined,
    quick: link.quick,
    tunnel: !link.quick && !lan && url.protocol === "https:" ? url.origin : "",
  };
}

// The dialog can move between home and editor while the native command is pending.
let pendingQuick: Promise<RemoteLink> | undefined;

export function useRemoteSharing(onChange: () => Promise<void>) {
  const [link, setLink] = useState<RemoteLink | null>(null);
  const [connecting, setConnecting] = useState(false);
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
        let next: RemoteLink | null;
        const pending = pendingQuick;
        if (pending) {
          setConnecting(true);
          try { next = await pending; }
          catch (e) {
            if (alive && version === generation.current) setError((e as Error)?.message || "外网启动失败");
            return;
          } finally { if (alive && version === generation.current) setConnecting(false); }
        } else next = await remoteStatus();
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

  async function manage(op: DeviceOperation, id?: string) {
    const request = ++generation.current;
    setBusy(true);
    setError("");
    try {
      const next = await manageRemoteDevice(op, id);
      if (request !== generation.current) return;
      needsRefresh.current ||= next.changed;
      setLink(next);
    } catch (e) {
      if (request === generation.current) setError((e as Error)?.message || "无法更新设备，请重试。");
    } finally {
      if (request === generation.current) setBusy(false);
    }
  }

  async function change(options?: SharingOptions) {
    const request = ++generation.current;
    setConnecting(Boolean(options?.quick));
    setBusy(true);
    setError("");
    try {
      if (link || connecting) {
        pendingQuick = undefined;
        await stopRemote();
        if (request !== generation.current) return;
        setLink(options && link ? { ...link, remaining: 0, online: false } : null);
      }
      if (options) {
        const { path, projects, lan, tunnel, address } = options;
        const start = startRemote(path, lan, tunnel, address, projects, options.quick);
        if (options.quick) pendingQuick = start;
        let next: RemoteLink;
        try { next = await start; }
        finally { if (pendingQuick === start) pendingQuick = undefined; }
        if (request !== generation.current) return;
        setLink(next);
      }
      setSyncError(false);
    } catch (e) {
      if (request !== generation.current) return;
      setError((e as Error)?.message || "无法更改共享，请检查项目、网络地址和端口。");
    } finally {
      if (request === generation.current) { setBusy(false); setConnecting(false); }
    }
  }
  const state = error || syncError ? "error" : !link ? "idle" : !active ? "expired"
    : !link.paired ? "waiting" : link.online ? "online" : "paired";
  return { link, busy, connecting, state, change, manage, error: error || (syncError ? "正在重试同步共享状态…" : "") } as const;
}
