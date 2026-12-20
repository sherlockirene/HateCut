import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

// Browser-only toolbar fixtures. No Storybook action reaches desktop IPC.
export function mockHomePreviewCommands() {
  mockIPC(() => null);
  return () => clearMocks();
}
