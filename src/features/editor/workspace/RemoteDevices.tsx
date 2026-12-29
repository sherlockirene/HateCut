import { useState } from "react";
import { Laptop, Smartphone } from "lucide-react";
import type { RemoteDevice } from "../../../platform/nativeRemote";

function time(seconds: number) {
  return new Date(Date.now() - seconds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
export function RemoteDevices({ devices, busy, revoke }: {
  devices: RemoteDevice[]; busy: boolean; revoke: (id: string) => void;
}) {
  const [confirm, setConfirm] = useState("");
  return <section className="remote-devices" aria-label="已授权设备">
    <strong>已授权设备 · {devices.length}</strong>
    {devices.map(device => {
      const Icon = /iPhone|iPad|Android/.test(device.name) ? Smartphone : Laptop;
      return <div key={device.id} className="remote-device">
        <Icon aria-hidden size={18} />
        <div><strong>{device.name}</strong>
          <small>{device.online ? device.editing ? "正在编辑" : "在线" : "离线"} · {time(device.connected)} 连接</small>
          <small>上次活动 {time(device.last)} · {device.id.slice(0, 4)}</small>
        </div>
        {confirm === device.id ? <div>
          <button disabled={busy} onClick={() => { setConfirm(""); revoke(device.id); }}>确认断开</button>
          <button className="remote-text" onClick={() => setConfirm("")}>取消</button>
        </div> : <button disabled={busy} aria-label={"断开 " + device.name} onClick={() => setConfirm(device.id)}>断开</button>}
      </div>;
    })}
  </section>;
}
