import type { IntegrationStatus, SkillVersionStatus } from "../../platform/nativeEditorHandoff";

export function integrationAction(skill?: SkillVersionStatus, status?: IntegrationStatus) {
  if (!skill || status?.cli.state === "modified" || status?.media === "modified") return;
  if (skill.state === "unrecorded" && skill.canMigrate) return "安装内置版";
  if (skill.state === "update") return skill.installedVersion === skill.bundledVersion ? "修复 Skill" : "更新 Skill";
  if (skill.state === "current") {
    if (!status) return "同步本版 CLI";
    if (!status.connected) return "同步本版组件";
  }
}
