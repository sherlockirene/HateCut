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

test("Windows 编译将未使用变量和死代码视为错误，并使用 Node 24 版操作", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(workflow).toContain("RUSTFLAGS: -Dunused-variables -Ddead-code");
  for (const [action, major] of [["actions/checkout", 7], ["actions/setup-node", 7], ["pnpm/action-setup", 6]]) {
    expect(workflow).toMatch(new RegExp(`${action}@[a-f0-9]{40} # v${major}\\.`));
  }
});

test("Windows 链接内嵌前端并实际运行桌面窗口和工程回归", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(workflow).toContain("cargo build --manifest-path src-tauri/Cargo.toml --locked --bins --features tauri/custom-protocol");
  expect(workflow).toContain("podcastctl.exe --help");
  expect(workflow).toContain("--test collaboration --test project_folder_cli");
  expect(workflow).toContain("Start-Process -FilePath .\\src-tauri\\target\\debug\\podcast-desktop.exe");
  expect(workflow).toContain("$desktop.MainWindowHandle");
  expect(workflow).toContain("$desktop.Responding");
  expect(workflow).toContain("finally {");
});

test("Windows 执行存储边界和真实 CLI 只读盘点回归", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(workflow).toContain("--test windows_storage_cli");
  expect(workflow).toContain("--lib storage::boundaries");
});
