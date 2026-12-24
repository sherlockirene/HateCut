import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("Windows 基线直接检查前端、桌面、CLI 和测试目标，不依赖 Mac 启动脚本", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(workflow).toMatch(/runs-on: windows-/);
  expect(workflow).toContain("x86_64-pc-windows-msvc");
  expect(workflow).toContain("pnpm exec tsc");
  expect(workflow).toContain("pnpm exec vite build");
  for (const targets of ["--lib --bins", "--tests"]) {
    expect(workflow).toContain(`cargo check --manifest-path src-tauri/Cargo.toml --locked ${targets}`);
  }
  expect(workflow).not.toMatch(/with-source-tools|pnpm run build|continue-on-error: true/);
});
