import { afterEach, expect, it, vi } from "vitest";
import { sendRecording, uploadReceipt } from "./remoteUpload";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("报告上传进度，取消中断发送且不重传文件", async () => {
  const send = vi.fn();
  const headers = new Map<string, string>();
  class Transfer {
    upload: { onprogress?: (event: ProgressEvent) => void } = {};
    open() {}
    setRequestHeader(name: string, value: string) { headers.set(name, value); }
    send(file: File) {
      send(file);
      this.upload.onprogress?.({ lengthComputable: true, loaded: 3, total: 4 } as ProgressEvent);
    }
    abort() { (this as unknown as XMLHttpRequest).onabort?.call(this as unknown as XMLHttpRequest, {} as ProgressEvent<XMLHttpRequest>); }
  }
  vi.stubGlobal("XMLHttpRequest", Transfer);
  const progress = vi.fn();
  const task = sendRecording(new File(["abc"], "访谈.wav"), "operation", progress);
  expect(headers.get("x-upload-id")).toBe("operation");
  expect(progress).toHaveBeenCalledWith(75);
  task.cancel();
  await expect(task.done).rejects.toMatchObject({ name: "AbortError" });
  expect(send).toHaveBeenCalledTimes(1);
});

it("回执丢失只查询原上传结果，等待建项完成", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ state: "pending" }))
    .mockResolvedValueOnce(Response.json({ state: "done", id: "project" }));
  vi.stubGlobal("fetch", fetch);
  const result = uploadReceipt("job");
  await vi.advanceTimersByTimeAsync(1000);
  expect(await result).toEqual({ state: "done", id: "project" });
  expect(fetch.mock.calls.map(([url, options]) => [url, options.body])).toEqual([
    ["/upload-status", '"job"'], ["/upload-status", '"job"'],
  ]);
});

it("明确编号冲突不能把旧工程当成本次上传结果", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ state: "done", id: "old" }));
  vi.stubGlobal("fetch", fetch);
  expect(await uploadReceipt("duplicate", { code: "OPERATION_ID_CONFLICT" })).toEqual({ state: "conflict" });
  expect(fetch).not.toHaveBeenCalled();
});
