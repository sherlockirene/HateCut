import { useEffect, useRef, useState } from "react";
import { networkProgress, type NetworkActivity } from "../../platform/nativeRemote";
import { formatCacheBytes } from "../projects/projectFiles";

const phases = {
  check: "检查网络组件", download: "下载 Cloudflare Tunnel", verify: "校验并安装组件",
  register: "建立安全隧道", probe: "验证公网连接", retry: "正在重试公网连接",
};
export function NetworkProgress({ optional, onDone }: { optional?: boolean; onDone?: () => void }) {
  const [status, setStatus] = useState<NetworkActivity | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let alive = true;
    let active = false;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const next = await networkProgress();
        if (!alive) return;
        setStatus(next);
        if (active && !next) done.current?.();
        active = Boolean(next);
      } catch { /* Temporary IPC failure. The operation owns its final error. */ }
      if (alive) timer = setTimeout(check, 500);
    }
    void check();
    return () => { alive = false; clearTimeout(timer); };
  }, []);
  if (!status && optional) return null;
  const download = status?.phase === "download" && status.total > 0 ? status : null;
  const percent = download ? Math.min(100, Math.floor(download.received * 100 / download.total)) : undefined;
  return <div className="network-progress">
    <span>{phases[status?.phase ?? "check"]}{percent !== undefined && " " + percent + "%"}</span>
    <progress aria-label="外网启动进度" max={100} value={percent} />
    {download && <small>{formatCacheBytes(download.received)} / {formatCacheBytes(download.total)} · {formatCacheBytes(download.speed)}/s</small>}
  </div>;
}
