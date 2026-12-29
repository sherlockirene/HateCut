import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

type SnapshotAction = { op: string; id?: number };

export function mockSnapshotPreview(run: (action: SnapshotAction) => unknown) {
  mockIPC((command, args) => {
    if (command !== "project_snapshot") throw new Error("不属于示例预览的命令。");
    return run((args as { action: SnapshotAction }).action);
  });
  return clearMocks;
}
