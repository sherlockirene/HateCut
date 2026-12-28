import { expect, it, vi } from "vitest";
import { speechQueueRequests } from "./nativeSpeechQueue";
const { json, request } = vi.hoisted(() => ({ json: vi.fn(), request: vi.fn() }));
vi.mock("./remoteSession", () => ({ remote: true, json, request }));

it("通过共享工程重试失败任务", async () => {
  json.mockResolvedValueOnce([]);
  await speechQueueRequests("id").control({ assetId: "a", stream: 2 }, "retry_failed");
  expect(json).toHaveBeenCalledWith("id", "speech", { op: "retry_failed", assetId: "a", stream: 2 });
});
