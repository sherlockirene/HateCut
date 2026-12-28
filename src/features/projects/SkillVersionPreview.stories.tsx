import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { mockHomePreviewCommands } from "../../platform/homeStorybook";
import { useMemo, useRef } from "react";
import { codexReadyMessage } from "../agent-guide/guideStages";
import { AppearanceProvider } from "../../shared/theme/AppearanceControl";
import type { IntegrationStatus, SkillVersionStatus } from "../../platform/nativeEditorHandoff";
import ProjectHome from "./ProjectHome";

type Scenario = SkillVersionStatus["state"];
const bundledVersion = "1.3.0";
const installed: Record<Scenario, string | null> = {
  missing: null, unrecorded: null, current: bundledVersion, update: "1.2.0",
  modified: "1.2.0", newer: "1.4.0",
};

function fixture(state: Scenario, directoryExists = state !== "missing"): SkillVersionStatus {
  return { state, bundledVersion, installedVersion: installed[state], canOpen: directoryExists, ticket: state };
}

const projects = [
  { id: "synthetic-street", name: "合成演示 · 街角的声音", updated: Date.UTC(2026, 11, 16, 2), cacheBytes: 48 * 1024 ** 2, linked: true },
  { id: "synthetic-robot", name: "合成演示 · 机器人工坊", updated: Date.UTC(2026, 11, 10, 8), cacheBytes: 180 * 1024 ** 2, linked: true },
  { id: "synthetic-radio", name: "合成演示 · 周末电台", updated: Date.UTC(2026, 11, 4, 8), cacheBytes: 4 * 1024 ** 2, linked: true },
];

function SkillVersionPreview({ scenario, directoryExists, canMigrate, component }: { component?: "ready" | "outdated" | "modified"; scenario: Scenario; directoryExists?: boolean; canMigrate?: boolean }) {
  const state = useRef<SkillVersionStatus>({ ...fixture(scenario, directoryExists), canMigrate });
  const actions = useMemo(() => ({
    check: async () => state.current,
    inspect: component && (async (): Promise<IntegrationStatus> => ({
      channel: "release", skill: { ...state.current, channel: "release" },
      connected: component === "ready", compatible: component === "ready", needsSync: component !== "ready",
      cli: { state: component === "ready" ? "current" : component, installedVersion: "0.1.34", bundledVersion: "0.1.35" },
      speechWorker: "current", media: "current",
    })),
    open: async () => "预览：将打开安装 Skill 的根目录。",
    restore: async () => {
      state.current = fixture("current");
      return { status: state.current, backupPath: "示意位置 / Skill 备份 / podcast-edit" };
    },
  }), [component]);
  return <AppearanceProvider>
    <ProjectHome projects={projects} onImport={() => {}} onPick={async () => {}} onTryExample={async () => {}}
      skillVersion={actions}
      onConnectCodex={async () => { state.current = fixture("current"); return codexReadyMessage; }}
      onOpen={async () => {}} onManage={async () => {}} />
  </AppearanceProvider>;
}

const meta = {
  title: "设计预览/Codex 技能版本",
  id: "codex-skill-version",
  component: SkillVersionPreview,
  render: args => <SkillVersionPreview key={JSON.stringify(args)} {...args} />,
  parameters: { themes: { themeOverride: "深色" } },
  beforeEach: mockHomePreviewCommands,
} satisfies Meta<typeof SkillVersionPreview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Healthy: Story = { name: "组件已就绪", args: { scenario: "current", component: "ready" } };
export const Protected: Story = { name: "CLI 本机修改", args: { scenario: "current", component: "modified" } };
export const Upgrade: Story = {
  name: "升级后待同步",
  args: { scenario: "current", component: "outdated" },
  parameters: { themes: { themeOverride: "浅色" } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "查看 Codex 剪辑 Skill 版本" }));
    await expect(await canvas.findByRole("button", { name: "同步本版组件" })).toBeVisible();
  },
};

export const Update: Story = { name: "可更新", args: { scenario: "update" } };
export const Current: Story = { name: "已是本版", args: { scenario: "current" } };
export const Missing: Story = { name: "未安装", args: { scenario: "missing" } };
export const MissingWithDirectory: Story = { name: "未安装 · 已有 Skill 目录", args: { scenario: "missing", directoryExists: true } };
export const Unrecorded: Story = { name: "旧版未记录", args: { scenario: "unrecorded" } };
export const Modified: Story = { name: "本机有修改", args: { scenario: "modified" } };
export const Newer: Story = { name: "本机版本较新", args: { scenario: "newer" } };

export const Verification: Story = {
  name: "交互检查（示意数据）",
  args: { scenario: "update" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const updateHint = await canvas.findByRole("button", { name: "连接 Codex，Skill 可更新" });
    await userEvent.click(updateHint);
    const card = await canvas.findByRole("dialog", { name: "Codex 剪辑 Skill 版本" });
    await expect(within(card).getByText("1.2.0")).toBeVisible();
    await expect(within(card).getByText("1.3.0")).toBeVisible();
    await userEvent.click(within(card).getByRole("button", { name: "打开 Skill 目录" }));
    await expect(within(card).getByText("预览：将打开安装 Skill 的根目录。")).toBeVisible();
    await userEvent.click(within(card).getByRole("button", { name: "更新 Skill" }));
    await waitFor(() => expect(updateHint).not.toHaveAttribute("aria-expanded", "true"));
    await userEvent.click(await canvas.findByRole("button", { name: "查看 Codex 剪辑 Skill 版本" }));
    await waitFor(() => expect(within(card).getAllByText("1.3.0")).toHaveLength(2));
    await expect(within(card).queryByRole("button", { name: "更新 Skill" })).toBeNull();
    await expect(within(card).getByRole("button", { name: "同步本版 CLI" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(updateHint).toHaveFocus());
  },
};

export const DirectInstallVerification: Story = {
  name: "首次安装检查（示意数据）",
  args: { scenario: "missing", directoryExists: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const install = await canvas.findByRole("button", { name: "安装 Skill" });
    await expect(install).not.toHaveAttribute("aria-haspopup");
    await expect(canvas.queryByRole("dialog", { name: "Codex 剪辑 Skill 版本" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "打开 Skill 目录" })).toBeNull();
    await userEvent.click(install);
    await expect(await canvas.findByText(codexReadyMessage)).toBeVisible();
    await expect(await canvas.findByRole("button", { name: "查看 Codex 剪辑 Skill 版本" })).toBeVisible();
    await expect(canvas.queryByRole("dialog", { name: "Codex 剪辑 Skill 版本" })).toBeNull();
  },
};

export const LegacyInstall: Story = {
  name: "旧版未记录 · 文件已核对",
  args: { scenario: "unrecorded", canMigrate: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "查看 Codex 剪辑 Skill 版本" }));
    const install = await canvas.findByRole("button", { name: "安装内置版" });
    await waitFor(() => expect(install).toBeEnabled());
    await userEvent.click(install);
    await expect(await canvas.findByText(codexReadyMessage)).toBeVisible();
  },
};
