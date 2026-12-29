import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import { useState } from "react";
import "../../../app/remote.css";
import { HostContext, hostCapabilities } from "../../../platform/hostCapabilities";
import { mainTimelineRows, projectMainSequence, type MainSequenceDocument } from "../../../shared/mainSequence";
import type { MediaAsset, TextDeleteSlice } from "../../../shared/multitrack";
import App from "../App";
import { useCompactEditor } from "./useCompactEditor";

// A fictional transcript with character boundaries, not a live shared project.
const paragraphs = [
  "你第一次听见那个声音，是在哪儿？",
  "在下班路上的修鞋摊。师傅收工前拍了两下围裙，我才发现，原来这就是他的一天结束的声音。",
  "你每天经过那条路，怎么偏偏那天听见了？",
  "那天我摘下了耳机。我想试试，不绕路，不找特别的地方，只听平时就会经过的那几步路。",
  "后来，卖花的阿姨也开始给我留声音。她说，要录就录收摊的时候。",
];
const sampleRate = 48_000;
const stride = Math.round(0.24 * sampleRate);
const target = "拍了两下围裙";
let frame = 0;
const words: MainSequenceDocument["words"] = paragraphs.flatMap((paragraph, index) => {
  const result = Array.from(paragraph, (text, offset) => {
    const id = `p${index}-w${offset}`;
    const startFrame = frame;
    frame += stride;
    return {
      id, text, clipId: "recording", wordId: id, startFrame, endFrame: frame,
      sourceStartFrame: startFrame, sourceEndFrame: frame,
      partial: false, characterTimed: true, paragraphStart: offset === 0, paragraphJoin: offset !== 0,
    };
  });
  frame += sampleRate / 2;
  return result;
});
const sampleCount = frame;
const duration = sampleCount / sampleRate;
const asset: MediaAsset = {
  id: "mobile-sample", path: "街角的声音（演示）.wav", alignmentStatus: "ready", alignedStreams: [0],
  media: { startUs: 0, durationUs: Math.round(duration * 1e6), primaryStreamIndex: 0, tracks: [{ streamIndex: 0, title: "录音", startUs: 0, durationUs: Math.round(duration * 1e6) }] },
};
const sequence: MainSequenceDocument = {
  sequenceId: "main", revision: 1, canUndo: false, canRedo: false, words,
  timeline: {
    sampleRate, sampleCount, clips: [{ id: "recording", sourceId: asset.id, sourceStartFrame: 0,
      sourceEndFrame: sampleCount, timelineStartFrame: 0, timelineEndFrame: sampleCount }],
  },
};
const workspace = projectMainSequence(sequence, [asset]);
const selectionWord = `p1-w${paragraphs[1].indexOf(target)}`;
const browser = hostCapabilities(false, "iPhone");
const storyPath = "./iframe.html?id=editor-mobile--select-text&viewMode=story";

function Editor() {
  const [position, seek] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [deleted, setDeleted] = useState<TextDeleteSlice[]>([]);
  const demo = deleted.length ? projectMainSequence({
    ...sequence, words: words.filter((word) => !deleted.some((slice) => slice.id === word.id)),
  }, [asset]) : workspace;
  return <HostContext.Provider value={browser}>
    <App projectTitle="街角的声音 · 演示" demo={demo} saveStatus="已保存" onHome={() => { seek(0); setPlaying(false); }}
      sourceTrack={{ name: "主序列", sequenceOnly: true, primary: 0, track: 0, tracks: asset.media.tracks,
        duration, position, playing, error: "", seek, select() {}, pausePlayback: () => setPlaying(false),
        play(at) { if (at !== undefined) seek(at); setPlaying(value => at !== undefined || !value); } }}
      waveActions={{ revision: deleted.length ? 2 : 1, status: "", canUndo: Boolean(deleted.length), canRedo: false, busy: false,
        select() {}, remove() {}, deleteText: setDeleted, mute() {}, undo: () => setDeleted([]), redo() {}, export() {} }}
      sequenceTimeline={{ sampleRate, sampleCount, rows: mainTimelineRows(sequence.timeline, [asset], {}),
        boundaries: [0, sampleCount], words, disabled: false, insert() {} }}
      sourceLibrary={{ assets: [asset], readOnly: true, busy: false, choose() {}, add() {} }}
    />
  </HostContext.Provider>;
}

function MobileEditing() {
  return useCompactEditor()
    ? <Editor />
    : <iframe title="手机剪辑预览（390 像素）" src={storyPath} width={390} height={780}
        style={{ display: "block", maxWidth: "100%", margin: "0 auto", border: 0 }} />;
}

const meta = {
  title: "Editor/Mobile",
  component: MobileEditing,
  beforeEach() {
    document.documentElement.setAttribute("data-remote", "");
    return () => document.documentElement.removeAttribute("data-remote");
  },
} satisfies Meta<typeof MobileEditing>;
export default meta;

export const SelectText: StoryObj<typeof meta> = {
  name: "手机剪辑 / 长按选择",
  play: async ({ canvasElement }) => {
    if (canvasElement.querySelector("iframe")) return; // The nested 390px story runs these steps.
    const canvas = within(canvasElement);
    const word = await waitFor(() => {
      const element = canvasElement.querySelector(`[data-piece="${selectionWord}"]`);
      if (!element) throw new Error("等待演示文稿");
      return element;
    });
    const bounds = word.getBoundingClientRect();
    const press = {
      pointerType: "touch", pointerId: 1, isPrimary: true,
      clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2,
    };
    fireEvent.pointerDown(word, press);
    const extend = await canvas.findByRole("button", { name: "终点后移一字" });
    fireEvent.pointerUp(word, press);
    for (let index = 1; index < target.length; index++) await userEvent.click(extend);
    await waitFor(() => expect(Array.from(canvasElement.querySelectorAll("[data-selected-id]"), el => el.textContent).join("")).toBe(target));
    await expect(canvas.getByRole("button", { name: "试听所选" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: /^删除$/ })).toBeEnabled();
    const handles = within(canvasElement.ownerDocument.body);
    await expect(handles.getByRole("button", { name: "拖动选区起点" })).toBeVisible();
    await expect(handles.getByRole("button", { name: "拖动选区终点" })).toBeVisible();
  },
};
