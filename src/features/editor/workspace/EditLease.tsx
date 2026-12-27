import { useEffect, useState } from "react";
import { editLease } from "../../../platform/nativeRemote";

export function EditLease({ path }: { path: string }) {
  const [state, setState] = useState("");
  useEffect(() => {
    let open = true;
    let timer: number;
    async function check() {
      const next = await editLease(path, "check").catch(() => "offline");
      if (!open) return;
      setState(next);
      timer = window.setTimeout(check, 3500);
    }
    void check();
    return () => {
      open = false;
      clearTimeout(timer);
      void editLease(path, "release").catch(() => {});
    };
  }, [path]);
  if (state === "offline") return <span role="status">连接中断，正在重连…</span>;
  if (state !== "busy") return null;
  return <button type="button" title="另一设备正在编辑，接管后可在这里修改"
    onClick={() => void editLease(path, "take").then(setState).catch(() => setState("offline"))}>接管编辑</button>;
}
