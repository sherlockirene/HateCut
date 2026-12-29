import type { Meta, StoryObj } from "@storybook/react-vite";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { useState } from "react";
import { expect, fireEvent, waitFor, within } from "storybook/test";
import { mainTimelineRows, projectMainSequence } from "../../../shared/mainSequence";
import App from "../App";
import ProjectSnapshots from "../sessions/ProjectSnapshots";
import {
  introStoryAsset, introStoryFine, introStoryOriginal, introStoryOutline, introStoryPreciselyRestored, introStoryPrecise, introStoryPreciseCut,
  introStoryPreciseDeleted, introStoryPreciseRestoreId, introStoryRough, introStoryRestoreExcerpt,
  introStoryRestoreSelection, introStoryVersions, introStoryWaveforms,
} from "./introReadmeStoryFixture.ts";

const assets = [introStoryAsset];
const versions = [introStoryOriginal, introStoryRough, introStoryFine];

type Scene = "overview" | "versions" | "restore" | "cut" | "outline";
function IntroWorkspace({ scene }: { scene: Scene }) {
  const precise = scene === "restore" || scene === "cut";
  const [document, showVersion] = useState(precise ? introStoryPrecise : scene === "outline" ? introStoryOutline : introStoryFine);
  const [position, seek] = useState(precise ? introStoryPreciseCut.display.start / 48_000 : 0);
  const workspace = projectMainSequence(document, assets);
  const { sampleRate, sampleCount, clips } = document.timeline;
  const notAvailable = () => Promise.reject(new Error("此故事只展示示例状态；请在桌面示例中操作。"));
  return <App
    projectTitle="街角的声音 · 示例项目" demo={workspace} saveStatus="已保存" onHome={() => seek(0)}
    sourceMarks={document.marks}
    versionControl={<ProjectSnapshots path="intro-readme-story.podedit" revision={document.revision}
      onRestore={async ({ revision }) => {
        const version = versions.find(item => item.revision === revision);
        if (version) { showVersion(version); seek(0); }
      }} />}
    sourceTrack={{ name: "主序列", sequenceOnly: true, primary: 0, track: 0, tracks: introStoryAsset.media.tracks,
      duration: sampleCount / sampleRate, position, playing: false, error: "", play: at => { if (at !== undefined) seek(at); }, seek, select() {} }}
    waveActions={{ revision: document.revision, status: "", canUndo: document.canUndo, canRedo: document.canRedo,
      busy: false, select() {}, remove() {}, mute() {}, undo() {}, redo() {}, export() {},
      async restoreDelete(id, selection) {
        if (id !== introStoryPreciseRestoreId || selection?.start !== introStoryRestoreSelection.start
          || selection.end !== introStoryRestoreSelection.end) return notAvailable();
        showVersion(introStoryPreciselyRestored);
      },
      cutAudio: {
        async prepare(target) {
          if (target.deleteId !== introStoryPreciseRestoreId || target.edge !== introStoryPreciseCut.target.edge) return notAvailable();
          return introStoryPreciseCut;
        },
        audition: notAvailable, apply: notAvailable, stopPlayback() {},
        deleted: { revision: document.revision, read: async () => introStoryPreciseDeleted,
          listen: notAvailable, restore: notAvailable, stopPlayback() {} },
      },
    }}
    sequenceTimeline={{ sampleRate, sampleCount, rows: mainTimelineRows(document.timeline, assets, introStoryWaveforms),
      boundaries: [0, ...clips.map(clip => clip.timelineEndFrame)], words: document.words, disabled: false, insert() {} }}
    sourceLibrary={{ assets, readOnly: true, busy: false, choose() {}, add() {} }}
  />;
}

const meta = {
  title: "编辑器/街角的声音",
  id: "intro-readme-editor",
  component: IntroWorkspace,
  parameters: { themes: { themeOverride: "深色" }, layout: "fullscreen" },
  beforeEach() {
    let records = introStoryVersions;
    mockIPC((command, args) => {
      if (command !== "project_snapshot") throw new Error("不属于示例预览的命令。");
      const action = (args as { action: { op: string; id?: number } }).action;
      if (action.op === "list") return records;
      if (action.op === "restore") {
        const chosen = records.find(item => item.id === action.id);
        if (!chosen) return undefined;
        records = records.map(item => ({ ...item, active: item.id === chosen.id }));
        return { revision: chosen.revision, change: chosen.change };
      }
      throw new Error("预览只演示读取和恢复现有版本。");
    });
    return clearMocks;
  },
} satisfies Meta<typeof IntroWorkspace>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Overview: Story = {
  args: { scene: "overview" }, name: "完整剪辑工作台",
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("button", { name: "导出 WAV" })).toBeVisible();
    await expect(canvasElement.querySelector(".ProseMirror")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "工程版本" })).toBeVisible();
  },
};

export const Versions: Story = {
  args: { scene: "versions" }, name: "切换原始、粗剪与精剪",
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "工程版本" }));
    for (const version of introStoryVersions) await expect(await canvas.findByText(version.name)).toBeVisible();
  },
};

const deletedMarker = (root: HTMLElement) => root.querySelector(`[data-trace-id="${introStoryPreciseRestoreId}"] del`);
export const Restore: Story = {
  args: { scene: "restore" }, name: "删除痕迹 / 恢复一句话里的几个字",
  play: async ({ canvasElement }) => {
    const marker = await waitFor(() => {
      const found = deletedMarker(canvasElement);
      expect(found).toBeVisible();
      return found!;
    });
    const offset = marker.textContent!.indexOf(introStoryRestoreExcerpt);
    expect(offset).toBeGreaterThanOrEqual(0);
    const range = canvasElement.ownerDocument.createRange();
    range.setStart(marker.firstChild!, offset);
    range.setEnd(marker.firstChild!, offset + introStoryRestoreExcerpt.length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await fireEvent.mouseUp(marker);
    const dialog = within(await within(canvasElement).findByRole("dialog", { name: "删痕选区操作" }));
    await expect(dialog.getByRole("button", { name: "恢复所选文字和音频" })).toBeEnabled();
  },
};

export const Cut: Story = {
  args: { scene: "cut" }, name: "剪口 / 原音波形",
  play: async ({ canvasElement, userEvent }) => {
    const cutButton = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLButtonElement>(`[data-cut-target="${introStoryPreciseRestoreId}"][data-cut-edge="left"]`);
      expect(found).toBeVisible();
      return found!;
    });
    await userEvent.click(cutButton);
    const dialog = within(await within(canvasElement).findByRole("dialog", { name: "微调剪口" }));
    await expect(await dialog.findByRole("slider", { name: "剪口位置" })).toBeVisible();
  },
};


export const OutlineMarks: Story = {
  args: { scene: "outline" }, name: "正文金句和左侧大纲",
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    const tab = canvas.getByRole("tab", { name: "大纲" });
    await userEvent.click(tab);
    tab.blur();
    const outline = within(canvas.getByRole("navigation", { name: "文稿大纲" }));
    const rain = outline.getByRole("button", { name: "折叠「雨后的水果店」" });
    await expect(rain).toHaveAttribute("aria-expanded", "true");
    const rainChild = outline.getByRole("button", { name: "棚布与空筐的滴水声" });
    const soundChild = outline.getByRole("button", { name: "修鞋摊的收工声" });
    await expect(rainChild).toBeVisible();
    await expect(soundChild).toBeVisible();
    const quote = await waitFor(() => {
      const found = Array.from(canvasElement.querySelectorAll<HTMLElement>('[data-label="金句"]'))
        .find(node => node.textContent?.includes("我们缺的常常不是更灵敏的麦克风"));
      expect(found).toBeVisible();
      return found!;
    });
    quote.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  },
};
