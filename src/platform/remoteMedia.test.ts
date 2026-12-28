import { expect, it, vi } from "vitest";
import { speechQueueRequests } from "./nativeSpeechQueue";
import { requestSourcePreview, readEditorWaveforms } from "./nativeEditorMedia";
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
it("波形并行有限，一轨失败后仍加载其余轨", async () => {
  let active = 0, peak = 0;
  json.mockImplementation(async (_, __, { stream }) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (!stream) throw Error("offline");
    return [stream];
  });
  const seen: number[] = [];
  await expect(readEditorWaveforms("id", 1, [["a", [0,1,2,3,4]]], ([, stream]) => seen.push(stream))).rejects.toThrow("offline");
  expect(seen.sort()).toEqual([1,2,3,4]);
  expect(peak).toBe(2);
});

it("网页播放刷新源轨信息只读当前共享工程", async () => {
  const { readPlaybackWave } = await import("./nativePlayback");
  json.mockResolvedValueOnce({ revision: 7 });
  await expect(readPlaybackWave("id", "a")).resolves.toEqual({ revision: 7 });
  expect(json).toHaveBeenLastCalledWith("id", "read", { op: "wave_info", assetId: "a" });
});
