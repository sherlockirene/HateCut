import { act } from "react";
import { expect, it, vi } from "vitest";
import { mountPanelFixture } from "../../../platform/nativePanelFixture";
import { useMainDocument } from "./useMainDocument";

const read = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/nativeManuscript", () => ({
  readMainDocument: read, readManuscriptChanges: async () => ({ reset: true }),
}));

it("coalesces concurrent newer targets while an earlier read is pending", async () => {
  const panel = mountPanelFixture();
  let api!: ReturnType<typeof useMainDocument>;
  function Host() {
    api = useMainDocument("project", { beginTiming: vi.fn(), onPublished: vi.fn(), onAudioChange: vi.fn() });
    return null;
  }
  try {
    await panel.render(<Host />);
    let finish!: (value: unknown) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue({ revision: 2, change: 2 });
    await act(async () => {
      const calls = [1, 2, 2, 2].map(r => api.refreshMainDocument(r, r));
      finish({ revision: 1, change: 1 });
      await Promise.all(calls);
    });
    expect(api.mainDocument?.change).toBe(2);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    await panel.unmount();
  }
});
