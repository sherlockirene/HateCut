import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, waitFor, within } from "storybook/test";
import { useEffect, useMemo, useRef, useState } from "react";
import "../../../app/remote.css";
import { HostContext, hostCapabilities } from "../../../platform/hostCapabilities";
import { mainTimelineRows, projectMainSequence, type MainSequenceDocument } from "../../../shared/mainSequence";
import type { TextDeleteSlice, WaveRange } from "../../../shared/multitrack";
import App from "../App";
import {
  introStoryAsset, introStoryAudioUrl, introStoryFine, introStoryFirstCut, introStoryOriginal, introStoryWaveforms,
} from "./introReadmeStoryFixture.ts";
import { useCompactEditor } from "./useCompactEditor";

const assets = [introStoryAsset];
const target = introStoryOriginal.words.find(word => word.wordId === "first-fumble")!;
const browser = hostCapabilities(false, "iPhone");
const storyPath = (edited: boolean) => `./iframe.html?id=editor-mobile--${edited ? "edited-waveform" : "select-text"}&viewMode=story`;

function useDemoPlayback(document: MainSequenceDocument) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const player = useRef<HTMLAudioElement | null>(null);
  const { sampleRate, sampleCount, clips } = document.timeline;
  const duration = sampleCount / sampleRate;

  function stop() {
    const audio = player.current;
    player.current = null;
    audio?.pause();
    setPlaying(false);
  }

  useEffect(() => () => {
    const audio = player.current;
    player.current = null;
    audio?.pause();
  }, []);

  function seek(at: number) {
    stop();
    setPosition(Math.max(0, Math.min(duration, at)));
  }

  function play(at = position, until = duration) {
    stop();
    const end = Math.min(duration, until);
    function playSegment(from: number) {
      const clip = clips.find(item => from < item.timelineEndFrame / sampleRate);
      if (!clip || from >= end) { setPlaying(false); return; }
      const timelineStart = clip.timelineStartFrame / sampleRate;
      const timelineEnd = clip.timelineEndFrame / sampleRate;
      const base = (clip.sourceStartFrame ?? clip.timelineStartFrame) / sampleRate;
      const audio = new Audio(introStoryAudioUrl);
      const segmentEnd = Math.min(end, timelineEnd);
      player.current = audio;
      audio.currentTime = base + Math.max(0, from - timelineStart);
      audio.onplaying = () => { if (player.current === audio) setPlaying(true); };
      audio.ontimeupdate = () => {
        if (player.current !== audio) return;
        const current = timelineStart + Math.max(0, audio.currentTime - base);
        if (current >= segmentEnd) {
          audio.pause();
          player.current = null;
          setPosition(segmentEnd);
          if (segmentEnd < end) playSegment(segmentEnd);
          else setPlaying(false);
        } else setPosition(current);
      };
      audio.onended = () => {
        if (player.current !== audio) return;
        player.current = null;
        setPosition(segmentEnd);
        setPlaying(false);
      };
      void audio.play().catch(() => { if (player.current === audio) stop(); });
    }
    const start = Math.max(0, Math.min(end, at));
    setPosition(start);
    playSegment(start);
  }

  return { duration, position, playing, seek, play, stop };
}

function Editor({ edited }: { edited: boolean }) {
  const [cut, setCut] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [notice, setNotice] = useState("");
  const [range, select] = useState<WaveRange>();
  const document = cut ? introStoryFirstCut : edited ? introStoryFine : introStoryOriginal;
  const demo = useMemo(() => projectMainSequence(document, assets), [document]);
  const { sampleRate, sampleCount, clips } = document.timeline;
  const rows = useMemo(() => mainTimelineRows(document.timeline, assets, introStoryWaveforms), [document]);
  const playback = useDemoPlayback(document);

  function switchVersion(next: boolean) {
    playback.seek(target.startFrame / sampleRate);
    select(undefined);
    setNotice("");
    setCut(next);
  }

  function deleteText(slices: TextDeleteSlice[]) {
    const only = slices[0];
    if (edited) { setNotice("要练习删除，请打开手机剪辑的「长按选择」场景。"); return; }
    if (cut || slices.length !== 1 || only.id !== target.id || only.from !== 0 || only.to !== target.text.length) {
      setNotice("这个演示可试剪「我重新问」所在的完整一句。");
      return;
    }
    setCanRedo(false);
    switchVersion(true);
  }

  return <HostContext.Provider value={browser}>
    <App projectTitle={edited ? "街角的声音 · 精剪" : "街角的声音 · 原始访谈"} demo={demo} saveStatus={notice || "已保存"}
      onHome={() => { switchVersion(false); playback.seek(0); }}
      sourceTrack={{ name: "主序列", sequenceOnly: true, primary: 0, track: 0, tracks: introStoryAsset.media.tracks,
        duration: playback.duration, position: playback.position, playing: playback.playing, error: "",
        seek: playback.seek, select() {}, pausePlayback: playback.stop,
        play(at, until) {
          if (at === undefined && playback.playing) playback.stop(); else playback.play(at, until);
        } }}
      sourceMarks={document.marks}
      waveActions={{ revision: document.revision, status: "", range, canUndo: cut, canRedo: !cut && canRedo, busy: false,
        select, remove() { setNotice("这页演示按文字剪辑；选中「我重新问」所在的完整一句试试。"); },
        deleteText, mute() {},
        undo() { setCanRedo(true); switchVersion(false); },
        redo() { switchVersion(true); },
        export() { setNotice("体验实际录音导出，请在桌面版打开这份内置示例。"); } }}
      sequenceTimeline={{ sampleRate, sampleCount, rows,
        boundaries: [0, ...clips.map(clip => clip.timelineEndFrame)], words: document.words, disabled: false, insert() {} }}
      sourceLibrary={{ assets, readOnly: true, busy: false, choose() {}, add() {} }}
    />
  </HostContext.Provider>;
}

function MobileEditing({ edited = false }: { edited?: boolean }) {
  return useCompactEditor()
    ? <Editor edited={edited} />
    : <iframe title="手机剪辑预览（390 像素）" src={storyPath(edited)} width={390} height={780}
        style={{ display: "block", maxWidth: "100%", margin: "0 auto", border: 0 }} />;
}

const meta = {
  title: "Editor/Mobile",
  component: MobileEditing,
  parameters: { docs: { description: { component:
    "使用内置《街角的声音》完整录音、原始文稿和真实波形。可试听、切换波形、删除指定示例句及撤销；不连接桌面工程。"
  } } },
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
    const selector = `[data-piece="${CSS.escape(target.id)}"]`;
    const word = await waitFor(() => {
      const element = canvasElement.querySelector(selector);
      if (!element?.firstChild || element.firstChild.nodeType !== Node.TEXT_NODE) throw new Error("等待示例文稿");
      return element;
    });
    const initial = new Range();
    initial.setStart(word.firstChild!, 0);
    initial.setEnd(word.firstChild!, 1);
    const bounds = initial.getBoundingClientRect();
    const press = { pointerType: "touch", pointerId: 1, isPrimary: true,
      clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2 };
    fireEvent.pointerDown(word, press);
    await canvas.findByRole("button", { name: "终点后移一字" });
    fireEvent.pointerUp(word, press);

    // Keep the reproducible shot on one complete sentence-timed cue. Browser
    // range selection uses the same production range handler as manual selection.
    const parts = canvasElement.querySelectorAll(selector);
    const sentence = new Range();
    const first = parts[0].firstChild!;
    const last = parts[parts.length - 1].lastChild!;
    sentence.setStart(first, 0);
    sentence.setEnd(last, last.textContent!.length);
    fireEvent.pointerDown(parts[0], { pointerType: "mouse", button: 0 });
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(sentence);
    fireEvent.mouseUp(parts[0]);
    await waitFor(() => expect(Array.from(canvasElement.querySelectorAll("[data-selected-id]"), el => el.textContent).join("")).toBe(target.text));
    await expect(canvas.getByRole("button", { name: "试听所选" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: /^删除$/ })).toBeEnabled();
    const handles = within(canvasElement.ownerDocument.body);
    await expect(handles.getByRole("button", { name: "拖动选区起点" })).toBeVisible();
    await expect(handles.getByRole("button", { name: "拖动选区终点" })).toBeVisible();
  },
};

export const EditedWaveform: StoryObj<typeof meta> = {
  name: "手机剪辑 / 深色剪辑痕迹与波形",
  args: { edited: true },
  parameters: { themes: { themeOverride: "深色" } },
  play: async ({ canvasElement }) => {
    if (canvasElement.querySelector("iframe")) return;
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "剪辑痕迹" })).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.getByRole("button", { name: "展开波形" })).toHaveAttribute("aria-expanded", "false");
    const waveform = canvasElement.querySelector('[data-sequence-lane="output"] .timeline-signal');
    await expect(waveform).toBeVisible();
    const deleted = canvasElement.querySelector('[data-edit-trace="delete"] del');
    await expect(deleted).not.toBeVisible();
    fireEvent.click(deleted!.closest("[data-trace-id]")!);
    await waitFor(() => expect(deleted).toBeVisible());
    await expect(deleted).toHaveTextContent(target.text);
    const moved = canvasElement.querySelector('[data-edit-trace="move"]');
    await expect(moved).toBeVisible();
  },
};
