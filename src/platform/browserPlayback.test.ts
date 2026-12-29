import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prefetchBrowserAudio, clearBrowserAudio, start, status, stop } from "./browserPlayback";

const { request, decode, play, halt } = vi.hoisted(() => ({
  request: vi.fn(), decode: vi.fn(), play: vi.fn(), halt: vi.fn(),
}));
vi.mock("./remoteSession", () => ({ request }));
vi.mock("./editorTransport", () => ({
  documents: new Map([["project", { revision: 1, audioRevision: 1, timeline: { sampleCount: 48000, sampleRate: 48000 } }]]),
}));

function run(id: number, audioRevision = 1, endUs?: number) {
  return start({ id, path: "project", assetId: null,
    request: { revision: id, audioRevision, startUs: 0, stream: null, original: false, endUs } });
}

beforeEach(() => {
  request.mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(1) });
  decode.mockResolvedValue({ duration: 1, length: 48000, numberOfChannels: 2 });
  vi.stubGlobal("document", { createElement: () => ({ canPlayType: () => "probably" }) });
  vi.stubGlobal("OfflineAudioContext", class { decodeAudioData = decode; });
  vi.stubGlobal("AudioContext", class {
    currentTime = 0;
    resume() {}
    close() {}
    decodeAudioData = decode;
    createBufferSource() { return { connect() {}, start: play, stop: halt }; }
  });
});

afterEach(() => {
  clearBrowserAudio();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("同一音频版本复用缓存，音频改变重新获取，定界试听只用 WAV", async () => {
  for (const [id, revision, end] of [[1, 1], [2, 1], [3, 2], [4, 2, 1000000]]) {
    await run(id, revision, end);
    await vi.waitFor(() => expect(status(id)?.phase).toBe("playing"));
    stop(id);
  }
  expect(request.mock.calls.map(call => call[2].compressed)).toEqual([true, true, false]);
  expect(halt).toHaveBeenCalledTimes(4);
});

it("压缩格式时长不符时自动回退 WAV", async () => {
  decode.mockResolvedValueOnce({ duration: 1.1 });
  await run(1);
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  expect(request.mock.calls.map(call => call[2].compressed)).toEqual([true, false]);
});

it("停止时中断请求，不让迟到的音频再次发声", async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  request.mockReturnValueOnce(pending);
  await run(1);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  stop(1);
  expect(request.mock.calls[0][3].aborted).toBe(true);
  resolve(new Response("late"));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(play).not.toHaveBeenCalled();
  expect(status(1)).toBeNull();
});

it("压缩解码抛出普通异常也回退 WAV", async () => {
  decode.mockRejectedValueOnce(new TypeError("unsupported"));
  await run(1);
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce(), { timeout: 400 });
  expect(request.mock.calls.map(call => call[2].compressed)).toEqual([true, false]);
});

it("音频仍被挂起时不能报告正在播放", async () => {
  vi.stubGlobal("AudioContext", class {
    state = "suspended";
    resume() {}
    close() {}
  });
  await run(1);
  await vi.waitFor(() => expect(status(1)?.phase).toBe("failed"));
  expect(request).not.toHaveBeenCalled();
  expect(status(1)?.error).toMatchObject({ message: expect.stringContaining("播放") });
});

it("弱网首次断开后重取同一片段，只播放一次", async () => {
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await run(70);
  await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1), { timeout: 1800 });
  expect(request.mock.calls[1][2]).toEqual(request.mock.calls[0][2]);
});

it("停止时取消等待中的重试", async () => {
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await run(71);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  stop(71);
  await new Promise(resolve => setTimeout(resolve, 450));
  expect(request).toHaveBeenCalledOnce();
  expect(play).not.toHaveBeenCalled();
});

it("邻近点播复用同一块并按实际偏移起播，修改音频后失效", async () => {
  const seek = async (id: number, audioRevision: number, startUs: number) => {
    await start({ id, path: "project", assetId: null, request: {
      revision: id, audioRevision, startUs, stream: null, original: false,
    } });
    await vi.waitFor(() => expect(status(id)?.phase).toBe("playing"));
    stop(id);
  };
  await seek(1, 1, 120000);
  await seek(2, 1, 730000);
  expect(request).toHaveBeenCalledOnce();
  expect(play).toHaveBeenLastCalledWith(0, .73, .27);
  await seek(3, 2, 730000);
  expect(request).toHaveBeenCalledTimes(2);
});

it("连续点播取消旧位置，即使旧请求最后完成也不会覆盖当前音频", async () => {
  let finish!: (r: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>(done => { finish = done; }));
  await run(81);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  await run(82, 2);
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  finish(new Response("late"));
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(play).toHaveBeenCalledOnce();
  expect(status(81)).toBeNull();
  expect(status(82)?.phase).toBe("playing");
});

it("空闲预取不发声，点击接管未完成的请求，退出后清空", async () => {
  let finish!: (r: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>(done => { finish = done; }));
  prefetchBrowserAudio("project", 500000);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(play).not.toHaveBeenCalled();
  await run(2);
  finish(new Response("warm"));
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledOnce();
  clearBrowserAudio();
  await run(3);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
});

it("另一设备改动音频后不接管旧预取，迟到响应不能进入缓存", async () => {
  let finish!: (r: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>(done => { finish = done; }));
  prefetchBrowserAudio("project", 0);
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  await run(5, 2);
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  expect(request.mock.calls[0][3].aborted).toBe(true);
  finish(new Response("stale"));
  await run(6, 2);
  await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(2));
  expect(request).toHaveBeenCalledTimes(2);
  expect(decode).toHaveBeenCalledOnce();
});

it("超过内存上限淘汰最早的块，最近块仍可复用", async () => {
  decode.mockResolvedValue({ duration: 1, length: 1200000, numberOfChannels: 2 });
  for (const revision of [1, 2, 2, 1]) {
    await run(revision, revision);
    await vi.waitFor(() => expect(status(revision)?.phase).toBe("playing"));
    stop(revision);
  }
  expect(request).toHaveBeenCalledTimes(3);
});
