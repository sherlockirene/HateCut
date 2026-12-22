import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EditTraceDetail } from "./EditTraceReview";
import { audioWindow, dragRange, editedRange } from "./DeletedAudio";

it("保留反向拖选、限制边界、点击不选中整段", () => {
  expect(dragRange(300, 40, 500)).toEqual({ start: 40, end: 300 });
  expect(dragRange(300, 700, 500)).toEqual({ start: 300, end: 500 });
  expect(dragRange(300, 300, 500)).toBeUndefined();
  expect(audioWindow(400, 200, 500)).toEqual({ start: 300, end: 500 });
  expect(audioWindow(-50, 200, 60)).toEqual({ start: 0, end: 60 });
});
it("只有可独立恢复的单段痕迹显示原音入口", () => {
  const card = (audioFrames?: number, canRestore = true) => renderToStaticMarkup(
    <EditTraceDetail trace={{ id: "d", kind: "delete", text: "声音", frame: 0, audioFrames, canRestore }}
      audio={{ revision: 1, read: async () => { throw Error(); }, listen: async () => [], restore: async () => {}, stopPlayback() {} }}
      close={() => {}} restore={async () => {}} />);
  expect(card(48000)).toContain("查看原音");
  expect(card(48000)).toContain("恢复整段");
  expect(card(48000, false)).not.toContain("查看原音");
  expect(card()).not.toContain("查看原音");
});

it("键入多位秒数时允许暂时清空，并拒绝颠倒或越界的端点", () => {
  const selected = { start: 480000, end: 960000 };
  expect(editedRange(selected, "end", "", 1440000)).toBeUndefined();
  expect(editedRange(selected, "end", "1", 1440000)).toBeUndefined();
  expect(editedRange(selected, "end", "12.5", 1440000)).toEqual({ start: 480000, end: 600000 });
  expect(editedRange(selected, "end", "31", 1440000)).toBeUndefined();
  expect(editedRange(selected, "start", "0", 1440000)).toEqual({ start: 0, end: 960000 });
});

it("连续区域只显示一个恢复动作，选区不会回退到整段", () => {
  const card = (selection: boolean) => renderToStaticMarkup(<EditTraceDetail
    trace={{ id: "d", kind:"delete", text:"甲乙", frame:0, group:["d","gap","e"], canRestore:true, audioFrames:200 }}
    selection={selection} textRange={selection ? {start:0,end:1} : undefined}
    audio={{ revision:1, listenGroup:async()=>[], restoreGroup:async()=>{}, read:async()=>{throw Error();},listen:async()=>[], restore:async()=>{},stopPlayback(){} }}
    close={()=>{}} restore={async()=>{}} />);
  expect(card(false)).toContain("试听原音");
  expect(card(true)).toContain("试听所选");
  expect(card(false)).toContain("恢复整段");
  expect(card(false)).not.toContain("仅恢复此条");
  expect(card(true)).toContain("恢复所选文字和音频");
  expect(card(true)).not.toContain("恢复整段");
});

it("长选区按 48k 原音续播，整页结束、短尾和超过两页都没有缺帧或重复", async () => {
  const { previewPage } = await import("./DeletedAudio");
  for (const total of [960000, 1920000, 1920001, 2208048]) {
    let cursor = 0;
    for (let n = 0; n < 5; n++) {
      const page = previewPage(cursor, 3000000, Math.min(960000, total - cursor));
      expect(page.start).toBe(cursor);
      cursor += page.frames;
      if (!page.more) break;
    }
    expect(cursor).toBe(total);
  }
});

it("按音频时钟预排下一页，取消时同时停止预排和正在播放的声音", async () => {
  const { vi } = await import("vitest");
  const { AudioSession } = await import("../../playback/audioSession");
  const nodes: {start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended?: () => void}[] = [];
  vi.stubGlobal("AudioContext", class {
    currentTime = 2;
    async resume() {}
    createBufferSource() {
      const node = { start: vi.fn(), stop: vi.fn(), connect() {}, disconnect() {} };
      nodes.push(node);
      return node;
    }
  });
  try {
    const session = new AudioSession(48000);
    let loaded = 0;
    const ended = vi.fn();
    const play = () => session.playPages(async () => ({
      buffer: { sampleRate: 48000 } as AudioBuffer, frames: 48000, more: ++loaded % 2 === 1,
    }), ended, () => {});
    await play();
    expect(nodes[0].start).toHaveBeenCalledWith(2, 0, 1);
    expect(nodes[1].start).toHaveBeenCalledWith(3, 0, 1);
    session.stop();
    for (const node of nodes) expect(node.stop).toHaveBeenCalledOnce();
    expect(ended).not.toHaveBeenCalled();
    await play();
    nodes[2].onended!();
    nodes[3].onended!();
    expect(ended).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

it("单条和跨记录的文字划选都直接试听准确选区，不要求先展开波形", () => {
  const html = renderToStaticMarkup(<EditTraceDetail
    trace={{ id: "single", kind: "delete", text: "甲乙", frame: 0, canRestore: true, audioFrames: 3000000 }}
    selection textRange={{start: 0, end: 1}}
    audio={{ revision: 1, listenGroup: async () => [], read: async () => { throw Error(); },
      listen: async () => [], restore: async () => {}, stopPlayback() {} }}
    close={() => {}} restore={async () => {}} />);
  expect(html).toContain("试听所选");
  expect(html).not.toContain("恢复整段");
});
