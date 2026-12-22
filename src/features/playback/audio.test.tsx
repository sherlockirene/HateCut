import { AudioSession } from "./audioSession";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { useAudio } from "./audio";

const buffer: AudioBuffer = {
  sampleRate: 1, numberOfChannels: 1, length: 1, duration: 1,
  getChannelData: () => new Float32Array(1),
  copyFromChannel() {}, copyToChannel() {},
};

afterEach(() => { vi.unstubAllGlobals(); });

test("取消、替换和卸载后旧请求不会继续播放", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("HTMLIFrameElement", class {});
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const ownerDocument = Object.assign(new EventTarget(), { nodeType: 9, defaultView: window });
  const host = Object.assign(new EventTarget(), { nodeType: 1, tagName: "DIV", ownerDocument });
  const root = createRoot(host as unknown as HTMLElement);
  const close = vi.fn(async () => {});
  const stop = vi.fn();
  const start = vi.fn();
  let resume!: () => void;
  vi.stubGlobal("AudioContext", class {
    currentTime = 0;
    close = close;
    resume = vi.fn(async () => {}).mockImplementationOnce(() => new Promise<void>(r => { resume = r; }));
    createBuffer() { return { copyToChannel() {} }; }
    createBufferSource() { return { start, stop, connect() {}, disconnect() {} }; }
  });

  let audio!: ReturnType<typeof useAudio>;
  function Probe() { audio = useAudio(buffer); return null; }
  await act(async () => root.render(<Probe />));
  const play = (key: string) => audio.play(key, [{ start: 0, end: 1 }]);
  await act(async () => {
    const pending = play("a");
    audio.stop();
    resume();
    await pending;
  });
  expect(start).not.toHaveBeenCalled();
  await act(async () => { await play("b"); await play("c"); });
  expect(start).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(audio.playing).toBe("c");
  await act(async () => root.unmount());
  expect(close).toHaveBeenCalledOnce();
});

test("关闭后忽略迟到的解码结果和失败", async () => {
  const create = vi.fn();
  vi.stubGlobal("AudioContext", class {
    async resume() {}
    async close() {}
    createBufferSource = create;
  });
  const session = new AudioSession();
  for (const fail of [false, true]) {
    let finish!: () => void;
    const pending = session.play(() => new Promise<AudioBuffer>((resolve, reject) => {
      finish = () => fail ? reject(new Error("late")) : resolve(buffer);
    }), vi.fn());
    await Promise.resolve();
    session.close();
    finish();
    expect(await pending).toBeUndefined();
  }
  expect(create).not.toHaveBeenCalled();
});

test("删痕暂停续播复用原音频时钟，不重建或重复排队", async () => {
  const suspend = vi.fn(async () => {});
  const resume = vi.fn(async () => {});
  const start = vi.fn();
  vi.stubGlobal("AudioContext", class {
    currentTime = 0;
    suspend = suspend;
    resume = resume;
    createBufferSource() { return { start, stop() {}, connect() {}, disconnect() {} }; }
  });
  const session = new AudioSession();
  await session.playPages(async () => ({buffer, frames: 1, more: false}), vi.fn(), vi.fn());
  await session.pause();
  await session.resume();
  expect(suspend).toHaveBeenCalledOnce();
  expect(resume).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenCalledOnce();
  session.stop();
});
