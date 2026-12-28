import { expect, it } from "vitest";
import { integrationAction } from "./integrationAction";
import type { IntegrationStatus } from "../../platform/nativeEditorHandoff";

const skill = { state: "current", ticket: "test", bundledVersion: "1.5.0", canOpen: true } as const;
const ready: IntegrationStatus = {
  skill, channel: "release", compatible: true, connected: true, needsSync: false,
  cli: { state: "current", installedVersion: "1", bundledVersion: "1" }, media: "current", speechWorker: "current",
};

it("健康集成仅提供重新检查，过期与缺失可以同步", () => {
  expect(integrationAction(skill, ready)).toBeUndefined();
  for (const state of ["missing", "outdated"] as const) {
    expect(integrationAction(skill, { ...ready, connected: false, cli: { ...ready.cli, state } })).toBe("同步本版组件");
  }
  expect(integrationAction(skill, { ...ready, connected: false, speechWorker: "mismatch" })).toBe("同步本版组件");
});

it("保留自定义文件和较新版本，仅允许受管旧版本迁移", () => {
  for (const state of ["modified", "newer", "unrecorded"] as const) {
    expect(integrationAction({ ...skill, state }, ready)).toBeUndefined();
  }
  expect(integrationAction({ ...skill, state: "unrecorded", canMigrate: true }, ready)).toBe("安装内置版");
  expect(integrationAction(skill, { ...ready, connected: false, media: "modified" })).toBeUndefined();
  expect(integrationAction({ ...skill, state: "update" }, { ...ready, cli: { ...ready.cli, state: "modified" } })).toBeUndefined();
});
