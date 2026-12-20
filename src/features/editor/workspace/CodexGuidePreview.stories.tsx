import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { codexReadyMessage } from "../../agent-guide/guideStages";
import { AppearanceProvider } from "../../../shared/theme/AppearanceControl";
import ProjectHome from "../../projects/ProjectHome";
import workbench from "./WorkbenchPreview.stories";
import "./CodexGuidePreview.css";

type Scene = "home" | "transcribing" | "paused" | "failed" | "manuscript" | "outline";

function Preview({ scene }: { scene: Scene }) {
  const Editor = workbench.component;
  const processing = scene === "transcribing" || scene === "paused" || scene === "failed";
  return <AppearanceProvider>{scene === "home" ? <ProjectHome
    projects={[
      { id: "sample", name: "合成演示 · 街角的声音", updated: Date.UTC(2026, 11, 16, 2), cacheBytes: 48 * 1024 ** 2, linked: true },
      { id: "sample-2", name: "合成演示 · 机器人工坊", updated: Date.UTC(2026, 11, 10, 8), cacheBytes: 180 * 1024 ** 2, linked: true },
      { id: "sample-3", name: "合成演示 · 周末电台", updated: Date.UTC(2026, 11, 4, 8), cacheBytes: 4 * 1024 ** 2, linked: true },
    ]}
    onImport={() => {}} onPick={async () => {}}
    onTryExample={async () => {}}
    onConnectCodex={async () => codexReadyMessage}
    onOpen={async () => {}} onManage={async () => {}}
  /> : <Editor scene={processing ? "processing" : scene === "outline" ? "outline" : "reading"}
    processingState={scene === "paused" ? "paused" : scene === "failed" ? "blocked" : undefined} codexGuide />}</AppearanceProvider>;
}

const meta = {
  title: "设计预览/Codex 用法",
  id: "codex-guide-preview",
  component: Preview,
  beforeEach: workbench.beforeEach,
  parameters: { themes: { themeOverride: "深色" } },
} satisfies Meta<typeof Preview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Home: Story = { name: "首页 · 连接 Codex 与用法", args: { scene: "home" } };
export const Transcribing: Story = { name: "编辑器 · 转写中", args: { scene: "transcribing" } };
export const Paused: Story = { name: "编辑器 · 转写已暂停", args: { scene: "paused" } };
export const Failed: Story = { name: "编辑器 · 转写失败", args: { scene: "failed" } };
export const Manuscript: Story = { name: "编辑器 · 文稿就绪", args: { scene: "manuscript" } };
export const Outline: Story = { name: "编辑器 · 准备粗剪", args: { scene: "outline" }, parameters: { guideSessions: 20 } };

const finishOptions = [
  ["color", "A · 炫彩实心"],
  ["glass", "B · 玻璃彩线"],
  ["indigo", "C · 靛蓝纯色"],
] as const;

function CompareButtonFinishes() {
  const [finish, setFinish] = useState<(typeof finishOptions)[number][0]>("color");
  return <>
    <div className="codex-finish-preview-options" role="group" aria-label="Storybook 样式对比">
      {finishOptions.map(([value, label]) => <button key={value} type="button"
        aria-pressed={finish === value} onClick={() => setFinish(value)}>{label}</button>)}
    </div>
    <div className="codex-finish-preview" data-finish={finish}><Preview scene="home" /></div>
  </>;
}

export const ButtonStyles: Story = {
  name: "首页 · 三款按钮对比", args: { scene: "home" },
  render: () => <CompareButtonFinishes />,
};
