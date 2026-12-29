import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import App from "../../editor/App";
import { projectMainSequence, type MainSequenceDocument } from "../../../shared/mainSequence";
import { EditTraceDetail, EditTraceSidebar, EditorReviewTabs } from "./EditTraceReview";
import { SpeechReviewPopover } from "../speech/SpeechReviewPopover";
import type { ReviewTrace } from "./traceEntries";
import { CutEndpoint } from "./CutAudioWave";
import type { CutAudioAccess, CutEdge } from "../../../shared/cutAudio";
import "../../editor/App.css";
import "./EditTraceReviewStory.css";

const examples: ReviewTrace[] = [
  { id: "cut", audioFrames: 720000, kind: "delete", frame: 392000, text: "上次试开也是周二，来了三位。总之周二人不多。", canRestore: true,
    reason: "删去第二次重复的试开经过，保留改到周六后的结果。" },
  { id: "move", kind: "move", frame: 866000, fromFrame: 1482000, text: "旧伞是爷爷送的，所以一直留到现在。", canRestore: true,
    reason: "将这把伞的来历放到维修故事前，听众能先理解它为什么重要。" },
  { id: "old", kind: "delete", frame: 1776000, text: "等一下，我先把桌上的东西拿走。" },
];

async function fakeSound() {
  const rate = 24000;
  const frames = rate * 5;
  const data = new ArrayBuffer(44 + frames * 2);
  const wav = new DataView(data);
  for (const [i, text] of [[0,"RIFF"],[8,"WAVEfmt "],[36,"data"]] as const) {
    [...text].forEach((ch, offset) => wav.setUint8(i + offset, ch.charCodeAt(0)));
  }
  wav.setUint32(4, data.byteLength - 8, true);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, rate, true);
  wav.setUint32(28, rate * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i++) {
    wav.setInt16(44 + i * 2, Math.round(Math.sin(i / rate * Math.PI * 880) * 5000 * Math.sin(i / rate * Math.PI)), true);
  }
  return data;
}

function fakeCutAudio(setAdjusted: (value: string) => void): CutAudioAccess {
  return {
    deleted: {
      revision: 1, stopPlayback() {}, listen: fakeSound, listenGroup: fakeSound,
      async read() { throw Error("未提供原音"); },
      async restore() {},
      async restoreGroup(ids, selection) { setAdjusted(JSON.stringify({ ids, selection })); },
    },
    async prepare(target) {
      const original = { start: target.deleteId === "cut-second" ? 90 * 48000 : 25 * 48000,
        end: (target.deleteId === "long-cut" ? 90 : 160) * 48000 };
      const at = target.edge === "left" ? original.start : original.end;
      return { target, revision: 1, change: 1, projectId: "demo", assetId: "synthetic", stream: 0, join: 25 * 48000,
        window: { start: at - 240000, end: at + 240000 }, display: { start: at - 240000, end: at + 240000 },
        original, shade: { start: 25 * 48000, end: 160 * 48000 }, adjustable: true,
        detail: Array.from({ length: 216 }, (_, i) => Math.abs(Math.sin(i / 3) * Math.sin(i / 19)) * 0.7),
        boundary: { frame: at, occurrence: "demo-original", words: [
          { text: target.edge === "left" ? "保留的前句" : "删除的后半句", start: at - 48000, end: at },
          { text: target.edge === "left" ? "删除的前半句" : "保留的后句", start: at, end: at + 48000 },
        ] },
      };
    },
    async audition(_plan, range) {
      setAdjusted("listen:" + range.start + ":" + range.end);
      return fakeSound();
    },
    async apply(_plan, range) { setAdjusted("adjust:" + range.start + ":" + range.end); },
    stopPlayback() {},
  };
}

function Preview({ cutAudio = false, missing = false }: { cutAudio?: boolean; missing?: boolean }) {
  const [items, setItems] = useState(examples);
  const [id, setId] = useState<string>();
  const [adjusted, setAdjusted] = useState("");
  const [edge, setEdge] = useState<CutEdge>();
  const [origin, setOrigin] = useState(false);
  const [tab, setTab] = useState<"speech" | "traces">("traces");
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const selected = items.findIndex(item => item.id === id);
  const trace = items[selected];
  const access = fakeCutAudio(setAdjusted);

  function locate(item: ReviewTrace) { setOrigin(false); setId(item.id); }
  return <main className="trace-story">
    <div className="trace-story-host" ref={setHost}>
      <article className="trace-story-document">
        {adjusted && <output>{adjusted}</output>}
        <h2>周末修理摊</h2>
        {cutAudio && <p><button onClick={() => setEdge("left")}>微调左剪口</button>
          <button onClick={() => setEdge("right")}>微调右剪口</button></p>}
        <p>最初只有一张借来的折叠桌。{items.includes(examples[0]) && <button data-story-anchor="cut" aria-label="删除痕迹" onClick={() => locate(examples[0])}>删</button>}后来改到周六，第一次就排了十几个人。</p>
        <p>第一位来访者把伞放在桌上。{items.includes(examples[1]) && <button data-story-anchor="move" aria-label="移动痕迹" onClick={() => locate(examples[1])}>移入</button>}师傅先帮她换好了伞骨。</p>
        <p>录音里还提到了轮值。{items.includes(examples[1]) && <button data-story-anchor="origin" onClick={() => { locate(examples[1]); setOrigin(true); }}>移出</button>}</p>
        <p>摊子后来交给附近居民。<button data-story-anchor="old" aria-label="旧剪辑痕迹" onClick={() => locate(examples[2])}>删</button>两班都有搭档。</p>
      </article>
      {host && trace && <SpeechReviewPopover key={id + String(origin)} host={host} label="剪辑痕迹详情" related=".trace-entry,[data-story-anchor]"
        anchor={() => host.querySelector(origin ? '[data-story-anchor="origin"]' : `[data-story-anchor="${id}"]`)} close={() => setId(undefined)}>
        <EditTraceDetail key={trace.id} trace={trace} close={() => setId(undefined)}
          selection={missing} textRange={missing ? { start: 1, end: 3 } : undefined}
          audio={{
            revision: 1, stopPlayback() {},
            async read(input) {
              return { window: input.window ?? { start: 0, end: 480000 }, selected: null,
                words: [[24000, 144000, "上次试开"], [168000, 288000, "也是周二，"], [300000, 420000, "来了三位。"]],
                detail: Array.from({ length: 320 }, (_, n) => Math.sin(n * 3.67) * Math.cos(n / 23)) };
            },
            listen: () => fakeSound(),
            async restore(_, range) { setAdjusted("恢复 " + range.start + " – " + range.end); },
          }}
          previous={items[selected - 1] && (() => locate(items[selected - 1]))}
          next={items[selected + 1] && (() => locate(items[selected + 1]))}
          peer={trace.kind === "move" ? { label: origin ? "跳到新位置" : "跳到原位", jump: () => setOrigin(!origin) } : undefined}
          restore={async () => {
            if (missing) throw { code: "DELETE_RESTORE_ALIGNMENT_REQUIRED" };
            setItems(items.filter(item => item.id !== trace.id));
          }} />
      </SpeechReviewPopover>}
      {host && edge && <SpeechReviewPopover key={edge} host={host} label="微调剪口" close={() => setEdge(undefined)}>
        <CutEndpoint deleteId="cut" edge={edge} access={access} close={() => setEdge(undefined)} />
      </SpeechReviewPopover>}
    </div>
    <EditorReviewTabs tab={tab} setTab={setTab} speech={<aside className="speech-review-sidebar"><header><h2>语音核对</h2></header><p>当前没有需要核对的片段。</p></aside>}
      traces={<EditTraceSidebar traces={items} active={id} locate={locate} />} />
  </main>;
}

export default { title: "编辑器/剪辑痕迹", id: "edit-trace-review", component: Preview } satisfies Meta<typeof Preview>;
type Story = StoryObj<typeof Preview>;
function scene(initial: string, label: string, theme: string): Story {
  return { parameters: { themes: { themeOverride: theme } }, play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("button", { name: label }).then(button => button.click());
    const dialog = await canvas.findByRole("dialog", { name: "剪辑痕迹详情" });
    const reason = initial === "old" ? "未记录理由" : examples.find(item => item.id === initial)!.reason!;
    await waitFor(() => expect(within(dialog).getByText(reason)).toBeVisible());
  }};
}
export const Deletion = { ...scene("cut", "删除痕迹", "浅色"), name: "删除 · 浅色" };
export const Movement = { ...scene("move", "移动痕迹", "深色"), name: "移动 · 深色" };
export const Legacy = { ...scene("old", "旧剪辑痕迹", "深色"), name: "旧痕迹 · 未记录理由" };
export const ShortCut: Story = { name: "短波形 · 单端剪口", args: { cutAudio: true } };

const movedSequence: MainSequenceDocument = {
  sequenceId: "main", revision: 2, canUndo: false, canRedo: false,
  timeline: { sampleRate: 48_000, sampleCount: 144_000, clips: [] },
  words: ["维修摊已经开始了。", "师傅把工具摆上桌。", "有人带来一把旧伞。"].map((text, index) => ({
    id: `cue-${index}`, clipId: "recording", text, partial: false, paragraphStart: true,
    startFrame: index * 48_000, endFrame: (index + 1) * 48_000,
  })),
  editTraces: [
    { kind: "delete", deleteId: "cut-one", frame: 0, text: "重复的开场" },
    { kind: "move", moveId: "move-one", frame: 96_000, fromFrame: 48_000, text: "有人带来一把旧伞。",
      reason: "把旧伞的来历移到维修过程前。" },
  ],
};
const movedWorkspace = projectMainSequence(movedSequence, []);

export const MovementLifecycle: Story = {
  name: "正文移动痕迹 · 跳转与关闭",
  render: () => <App demo={movedWorkspace} projectTitle="剪辑痕迹回归"
    layoutStorage={{ getItem: () => '{"reviewOpen":true,"reviewTab":"traces"}', setItem() {} }}
    sourceTrack={{ name: "主序列", sequenceOnly: true, track: -1, tracks: [], position: 0, duration: 3,
      playing: false, error: "", play() {}, seek() {}, select() {} }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const detail = { name: "剪辑痕迹详情" };
    const destination = () => canvas.findByRole("button", { name: "移入" });
    const origin = () => canvas.findByRole("button", { name: "移出" });
    const open = async (action: string) => {
      try { return await canvas.findByRole("dialog", detail); }
      catch (cause) {
        const message = cause instanceof Error ? cause.message.split("\n", 1)[0] : String(cause);
        throw new Error(`${action}后应有且只有一个剪辑痕迹详情：${message}`);
      }
    };
    const closed = () => waitFor(() => expect(canvas.queryByRole("dialog", detail)).not.toBeInTheDocument());

    await userEvent.click(await destination());
    const first = await open("点击移入");
    await expect(fireEvent.keyDown(first, { key: "x" })).toBe(true);
    await userEvent.keyboard("{Escape}");
    await closed();
    await expect(await destination()).toHaveFocus();

    await userEvent.click(await destination());
    await open("再次点击移入");
    await userEvent.click(canvas.getByRole("article", { name: "逐字稿" }));
    await closed();

    await userEvent.click(await destination());
    await open("点击工具栏前打开详情");
    await userEvent.click(canvas.getByRole("group", { name: "文稿工具栏" }));
    await closed();

    const sidebar = within(canvas.getByRole("complementary", { name: "剪辑痕迹总览" }));
    await userEvent.click(sidebar.getByRole("button", { name: /把旧伞的来历移到维修过程前/ }));
    const back = within(await open("点击侧栏移动痕迹")).getByRole("button", { name: "跳到原位" });
    back.focus();
    await userEvent.keyboard("{Enter}");
    const returned = await open("键盘跳到原位");
    await expect(within(returned).getByRole("button", { name: "跳到新位置" })).toBeVisible();
    await expect(returned).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await closed();
    await expect(await origin()).toHaveFocus();

    await userEvent.click(await origin());
    await userEvent.click(within(await open("点击移出")).getByRole("button", { name: "跳到新位置" }));
    await userEvent.click(within(await open("返回移入")).getByRole("button", { name: "跳到原位" }));
    await userEvent.click(within(await open("再次跳到原位")).getByRole("button", { name: "上一处" }));
    await expect(within(await open("切换上一处")).getByText("删除痕迹")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await closed();
  },
};

export const SelectionStability: Story = {
  name: "精确文字选区 · 操作时保留",
  render: () => <App demo={movedWorkspace} projectTitle="精确选区回归"
    sourceTrack={{ name: "主序列", sequenceOnly: true, track: -1, tracks: [], position: 0, duration: 3,
      playing: false, error: "", play() {}, seek() {}, select() {} }} />,
};

const longDeletedText = "摊位早晨开门，第一批修理的人已经在门外排起了长队。轮值结束后师傅们开始登记工具，核对第二天要更换的零件。另一段没有选中。";
const longDeletedWorkspace = projectMainSequence({ ...movedSequence,
  editTraces: [
    { kind: "delete", deleteId: "long-cut", frame: 0, text: longDeletedText, canRestore: true,
      cutJoin: { left: "long-cut", right: "cut-second", order: ["long-cut", "silent-gap", "cut-second"] } },
    { kind: "delete_partial", deleteId: "silent-gap", frame: 0, text: "旧间隔", canRestore: true },
    { kind: "delete", deleteId: "cut-second", frame: 0, text: "旁边是独立的一处被删内容。", canRestore: true },
    { kind: "delete", deleteId: "after-retained", frame: 960, text: "保留原音之后", canRestore: true,
      cutJoin: { left: "after-retained", right: "after-retained" } },
    { kind: "delete", deleteId: "cut-away", frame: 55000, text: "较远处另有一个剪口。", canRestore: true,
      cutJoin: { left: "cut-away", right: "cut-away" } },
  ],
}, []);
const readmeDeletedWorkspace = projectMainSequence({
  ...movedSequence,
  editTraces: [{ kind: "delete", deleteId: "long-cut", frame: 48_000,
    text: longDeletedText.slice(0, longDeletedText.indexOf("轮值结束")), canRestore: true }],
}, []);

function TraceSelectionWorkspace({ docs = false }: { docs?: boolean }) {
  const [done, setDone] = useState("");
  return <><output>{done}</output><App demo={docs ? readmeDeletedWorkspace : longDeletedWorkspace} projectTitle={docs ? "周末修理摊 · 示例" : "长删痕选区回归"}
    waveActions={{ revision: 1, canUndo: true, canRedo: false, busy: false, status: "",
      select() {}, remove() {}, mute() {}, undo() {}, redo() {}, export() {},
      cutAudio: fakeCutAudio(setDone),
      async restoreDelete(id, selection) { setDone(JSON.stringify({ id, selection })); } }}
    sourceTrack={{ name: "主序列", sequenceOnly: true, track: -1, tracks: [], position: 0, duration: 3,
      playing: false, error: "", play() {}, seek() {}, select() {} }}/></>;
}

export const LongTraceSelection: Story = {
  name: "两句删痕 · 选区菜单",
  render: () => <TraceSelectionWorkspace />,
};

export const ReadmePartialRestore: Story = {
  name: "README · 恢复所选文字和音频",
  render: () => <TraceSelectionWorkspace docs />,
  parameters: { layout: "fullscreen", themes: { themeOverride: "深色" } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const marker = await waitFor(() => {
      const deleted = canvasElement.querySelector('[data-trace-id="long-cut"] del');
      expect(deleted).toBeVisible();
      return deleted!;
    });
    const excerpt = "第一批修理的人已经在门外排起了长队";
    const offset = longDeletedText.indexOf(excerpt);
    const range = document.createRange();
    range.setStart(marker.firstChild!, offset);
    range.setEnd(marker.firstChild!, offset + excerpt.length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await fireEvent.mouseUp(marker);
    const dialog = within(await canvas.findByRole("dialog", { name: "删痕选区操作" }));
    await expect(dialog.getByRole("button", { name: "恢复所选文字和音频" })).toBeEnabled();
  },
};

function joinedEndpoints(theme: string): Story {
  return { ...LongTraceSelection, name: "共同剪口 · " + theme, parameters: { themes: { themeOverride: theme } },
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const endpoint = async (target: string, side: CutEdge, title: string, clock: string, polarity: string[]) => {
        const marker = canvasElement.querySelector<HTMLButtonElement>(
          '[data-cut-target="' + target + '"][data-cut-edge="' + side + '"]');
        await expect(marker?.querySelector("svg path")).toBeVisible();
        await userEvent.click(marker!);
        const panel = within(await canvas.findByRole("dialog", { name: "微调剪口" }));
        await expect(await panel.findByText(title)).toBeVisible();
        await expect(await panel.findByText(clock)).toBeVisible();
        for (const name of polarity) await expect(panel.getByText(name)).toBeVisible();
        const slider = panel.getByRole("slider", { name: "剪口位置" }) as HTMLInputElement;
        const listen = panel.getByRole("button", { name: "试听保留侧" });
        const draft = Number(slider.value) + 24000;
        for (const control of [slider, listen]) {
          await fireEvent.pointerDown(control, { button: 0, buttons: 1, pointerId: 1 });
          if (control === slider) await fireEvent.change(slider, { target: { value: String(draft) } });
          await fireEvent.pointerMove(control, { buttons: 1, pointerId: 1, clientX: 2 });
          await waitFor(() => expect(slider).toBeVisible());
          await fireEvent.pointerUp(control, { button: 0, pointerId: 1 });
          expect(panel.getByRole("slider")).toBe(slider);
          expect(slider.valueAsNumber).toBe(draft);
        }
        await fireEvent.click(listen);
        await canvas.findByText(side === "left" ? "listen:" + draft + ":4320000" : "listen:4320000:" + draft);
        expect(panel.getByRole("slider")).toBe(slider);
        await userEvent.keyboard("{Escape}");
      };
      await endpoint("long-cut", "left", "删段起点", "原音 00:25.000", ["保留的前句", "删除的前半句"]);
      await endpoint("cut-second", "right", "删段终点", "原音 02:40.000", ["删除的后半句", "保留的后句"]);
      canvasElement.dataset.endpointsVerified = "yes";
    },
  };
}
export const JoinDark = joinedEndpoints("深色");
export const JoinLight = joinedEndpoints("浅色");

function deletedScene(missing: boolean): Story {
  return {
    args: { missing },
    parameters: { themes: { themeOverride: missing ? "深色" : "浅色" } },
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await userEvent.click(await canvas.findByRole("button", { name: "删除痕迹" }));
      const dialog = within(await canvas.findByRole("dialog"));
      await userEvent.click(await dialog.findByText(missing ? "恢复所选文字和音频" : "查看原音"));
      const word = await dialog.findByText("也是周二，");
      expect(dialog.queryByText("恢复整段")).toBeNull();
      expect(dialog.queryByText("恢复选区")).toBeNull();
      await userEvent.click(word);
      expect(dialog.getByLabelText("起点秒数")).toHaveValue(3.5);
      expect(dialog.getByLabelText("终点秒数")).toHaveValue(6);
      expect(dialog.getByText("试听恢复效果")).toBeEnabled();
    },
  };
}
export const DeletedLight = deletedScene(false);
export const DeletedFallback = deletedScene(true);

export const CrossRegionSelection: Story = {
  ...LongTraceSelection, name: "旧工程 · 跨记录恢复",
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const marker = await waitFor(() => {
      const body = canvasElement.querySelector('[data-trace-id="long-cut"] del');
      expect(body).toBeTruthy();
      return body!;
    });
    expect(marker.textContent).toBe(longDeletedText + "旁边是独立的一处被删内容。");
    expect(canvasElement.querySelector('[data-trace-id="silent-gap"]')).toBeNull();
    expect(canvasElement.querySelector("[data-kept-frame]")?.textContent).toBe("保留 0.02 秒");
    const range = document.createRange();
    const selection = { start: longDeletedText.length - 3, end: longDeletedText.length + 2 };
    range.setStart(marker.firstChild!, selection.start);
    range.setEnd(marker.firstChild!, selection.end);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await fireEvent.mouseUp(marker);
    const dialog = within(await canvas.findByRole("dialog", { name: "删痕选区操作" }));
    expect(dialog.queryByText("恢复整段")).toBeNull();
    await userEvent.click(await dialog.findByText("恢复所选文字和音频"));
    await canvas.findByText(JSON.stringify({ ids: ["long-cut", "silent-gap", "cut-second"], selection }));
    canvasElement.dataset.selectionVerified = "yes";
  },
};

export const CaretTransport: Story = {
  name: "光标定位、选区重播与浮窗互斥",
  render: () => {
    const [position, seek] = useState(0);
    const [calls, record] = useState<string[]>([]);
    return <><output>{calls.join(",")}</output><App demo={longDeletedWorkspace} projectTitle="光标测试" onSourceStructure={async id => record(old => [...old, id])}
      sourceTrack={{ name: "主序列", sequenceOnly: true, track: -1, tracks: [], position, duration: 3,
        playing: false, error: "", play(start, end) { record(old => [...old, [start ?? position, end].join("-")]); },
        seek, select() {} }}/></>;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const piece = await waitFor(() => {
      const word = canvasElement.querySelector<HTMLElement>('[data-piece="cue-1"]');
      expect(word).toBeTruthy();
      return word!;
    });
    const rect = piece.getBoundingClientRect();
    await fireEvent.mouseUp(piece, { clientX: rect.left + 1, clientY: rect.top + 5 });
    await waitFor(() => expect(piece.querySelector("[data-playhead]") ?? piece.closest("[data-playhead]")).toBeTruthy());
    expect(canvas.queryByRole("group", { name: "选区工具" })).toBeNull();
    await fireEvent.keyDown(window, { key: " " });
    await userEvent.click(await canvas.findByRole("button", { name: "在光标处操作" }));
    await userEvent.click(await canvas.findByRole("button", { name: "分段" }));
    await canvas.findByText("1-,cue-1");
    const range = document.createRange();
    range.selectNodeContents(piece);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    await fireEvent.mouseUp(piece);
    await waitFor(() => expect(canvas.getByRole("group", { name: "选区工具" })).toBeVisible());
    for (let n = 0; n < 2; n++) await fireEvent.keyDown(window, { key: " " });
    await canvas.findByText("1-,cue-1,1-2,1-2");
    await userEvent.click(canvasElement.querySelector('[data-trace-id="long-cut"] del')!);
    await canvas.findByRole("dialog", { name: "剪辑痕迹详情" });
    expect(canvas.queryByRole("group", { name: "选区工具" })).toBeNull();
    canvasElement.dataset.selectionVerified = "yes";
  },
};
