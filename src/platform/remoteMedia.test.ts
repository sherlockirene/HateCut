import { expect, it, vi } from "vitest";
import { speechQueueRequests } from "./nativeSpeechQueue";
import { requestSourcePreview } from "./nativeEditorMedia";
const { json, request } = vi.hoisted(() => ({ json: vi.fn(), request: vi.fn() }));
vi.mock("./remoteSession", () => ({ remote: true, json, request }));

it("通过共享工程重试失败任务", async () => {
  json.mockResolvedValueOnce([]);
  await speechQueueRequests("id").control({ assetId: "a", stream: 2 }, "retry_failed");
  expect(json).toHaveBeenCalledWith("id", "speech", { op: "retry_failed", assetId: "a", stream: 2 });
});
it("试听只传素材标识、轨号与时间段", async () => {
  const range = { assetId: "a", stream: 3, startUs: 0, endUs: 12000000, review: false };
  request.mockResolvedValueOnce(new Response("wav"));
  expect(await requestSourcePreview({ path: "id", ...range })).toHaveProperty("byteLength", 3);
  expect(request).toHaveBeenCalledWith("id", "source", range);
});
