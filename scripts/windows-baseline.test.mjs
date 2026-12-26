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

test("Windows 校验媒体工具包并运行实际剪辑与导出", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(workflow).toContain("Get-FileHash");
  expect(workflow).toContain("MEDIA_TOOL_MISSING");
  expect(workflow).toContain("--test media_cli");
  expect(workflow).toContain("multitrack_subtitles_edit_preview_export_and_undo_round_trip");
  expect(workflow).toContain("exports_use_the_edited_sequence_and_never_ignore_scope_flags");
  expect(workflow).toContain("project_document_backup_cache_and_portable_media");
});

test("Windows 验证分发隔离与无模型任务恢复", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(workflow).toContain("--test windows_distribution_cli");
  expect(workflow).toContain("windows_missing_models_preserve_queue_and_document");
});

test("内测包使用独立媒体构建，安装验证通过后才上传", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const workflow = read("../.github/workflows/windows-baseline.yml");
  expect(workflow).toContain("Swatinem/rust-cache@");
  expect(workflow).toContain("cache: pnpm");
  expect(workflow).toContain("build-media-windows.sh");
  const release = workflow.split("\n  installer:")[1];
  expect(release).not.toContain("GyanD");
  expect(release).toMatch(/--release[\s\S]*tauri bundle --bundles nsis[\s\S]*test-windows-installer.ps1[\s\S]*upload-artifact/);
  const smoke = read("./test-windows-installer.ps1");
  for (const step of ["'/S'", "media probe", "MainWindowHandle", "Responding", "uninstall.exe", "Test-Path"]) {
    expect(smoke).toContain(step);
  }
});

test("Windows 安装后用随包 CLI 回归缺模型剪辑和示例工程", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const workflow = read("../.github/workflows/windows-baseline.yml");
  expect(workflow).toContain("shipped_mandarin_demo_has_all_cues_and_expected_edit_boundaries");
  expect(workflow).toContain("restore_uses_saved_boundaries_after_transcript_replacement");
  expect(read("./test-windows-installer.ps1")).toContain("test_windows_edit.py");
});

test("Windows 安装后使用独立配置的真实 CPU 模型转写示例", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const workflow = read("../.github/workflows/windows-baseline.yml");
  expect(workflow).not.toMatch(/setup_windows_asr|speech-worker.py|setup-python/);
  expect(workflow).toContain("build-windows-speech.ps1");
  expect(workflow).toContain("PodcastSpeech/");
  expect(read("./test-windows-installer.ps1")).toContain("setup-windows-asr.ps1");
  for (const file of ["worker.mm", "windows-worker.cpp"]) {
    expect(read("./native-speech/" + file)).toContain('#include "sensevoice.h"');
  }
  expect(workflow).toContain("native-speech/inputs.lock.json");
  expect(read("./test-windows-installer.ps1")).toContain("test_windows_asr.py");
});

test("Windows 模型归档和解压目录可同时包含中文和空格", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const setup = read("./native-speech/setup-windows-asr.ps1");
  expect(setup).toMatch(/Copy-Item -LiteralPath \$Archive[\s\S]*Get-FileHash[\s\S]*Push-Location -LiteralPath \$dir[\s\S]*tar\.exe -xf model\.tar\.bz2[\s\S]*finally[\s\S]*Pop-Location/);
  expect(setup).not.toMatch(/tar\.exe .*\$(Archive|dir)/);
  expect(read("./test-windows-installer.ps1")).toContain("语音 归档.tar.bz2");
});

test("原生字级对齐复用同一套推理与时间边界计算，安装时验证模型", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  for (const file of ["worker.mm", "windows-worker.cpp"]) {
    expect(read("./native-speech/" + file)).toContain('#include "alignment.h"');
    expect(read("./native-speech/" + file)).toContain('#include "benchmark.h"');
  }
  expect(read("./native-speech/setup-windows-asr.ps1")).toContain("--check-align");
  expect(read("./native-speech/build-windows-speech.ps1")).toContain("neutral-speech.lock.json");
  expect(read("./test_windows_asr.py")).toContain("restore_delete");
});

test("后台媒体处理、模型进程和 CLI 自检共享无窗口启动策略", () => {
  const source = file => readFileSync(new URL("../src-tauri/src/" + file, import.meta.url), "utf8");
  for (const file of ["media/ffmpeg.rs", "audio/pcm_cache.rs", "speech/worker.rs", "components/windows.rs", "agent.rs"]) {
    expect(source(file), file).not.toMatch(/Command::new\(|\.creation_flags\(/);
  }
  expect(source("media/ffmpeg.rs")).toContain("map(crate::background_command)");
  expect(source("audio/pcm_cache.rs")).toContain('ffmpeg::commands("ffmpeg")');
});

test("Windows 安装验收在移除模型之前运行性能基线，报告与安装包分开", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const smoke = read("./test-windows-installer.ps1");
  expect(smoke).toMatch(/Invoke-SpeechComponent repair[\s\S]*benchmark-windows-speech.py[\s\S]*Invoke-SpeechComponent remove/);
  const workflow = read("../.github/workflows/windows-baseline.yml");
  expect(workflow).toContain("speech_cache_reuses_decoder_output");
  expect(workflow).toContain("windows-performance.json");
  expect(workflow).toContain("GITHUB_STEP_SUMMARY");
});

test("安装版评测和功能验收从 Windows 原生环境解析 System32", () => {
  for (const script of ["benchmark-windows-speech.py", "test_windows_asr.py", "test_windows_edit.py"]) {
    const source = readFileSync(new URL(script, import.meta.url), "utf8");
    expect(source, script).toContain('Path(os.environ["SYSTEMROOT"]) / "System32"');
  }
});

test("Windows 长录音与线程对照检查模型复用和进程释放", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const bench = read("./benchmark-windows-speech.py");
  expect(bench.includes("seconds=300")).toBe(true);
  expect(bench.includes("for threads in (1, 2, 4)")).toBe(true);
  expect(bench.includes("modelLoads")).toBe(true);
  expect(read("./test-windows-installer.ps1").includes("treeWorkingMiB")).toBe(true);
});

test("Windows 稳态采样、线程中位数与长录音压力测试接入安装验收", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const bench = read("./benchmark-windows-speech.py");
  for (const token of ["seconds=1800", "median(", "GetQueuedCompletionStatus", "pcmPrefixMs"]) {
    expect(bench.includes(token), token).toBe(true);
  }
  expect(read("./test-windows-installer.ps1").includes("webViewCpuMs")).toBe(true);
  expect(read("../.github/workflows/windows-baseline.yml").includes("shared_speech_seek_matches_continuous_pcm")).toBe(true);
});

test("仅显式手动评测运行长音频和资源采样，默认验证独立 CLI 和交接", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const workflow = read("../.github/workflows/windows-baseline.yml");
  expect(workflow.includes("github.event_name == 'workflow_dispatch' && inputs.performance")).toBe(true);
  const smoke = read("./test-windows-installer.ps1");
  expect(smoke).toMatch(/if \(\$Performance\) \{\s+Invoke-Step 'manual benchmark' 1800 \$python .*benchmark-windows-speech/);
  expect(smoke).toMatch(/if \(\$Performance\) \{[^}]*Measure-DesktopIdle/);
  expect(smoke).toContain("agent install");
  expect(smoke).toContain("desktop.delivery");
  expect(smoke).toContain("speech handoff --project-id");
  expect(smoke).toContain("$track.transcription.done -and $track.alignment.done -and $track.punctuation.done");
  expect(smoke).toContain("speech-*.hatecut-speech-request");
});

test("安装验收先准备隔离用户目录并检查系统实际解析的存储路径", () => {
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(smoke).toMatch(/\$env:USERPROFILE = \(New-Item[^\n]*\n[^]*?AppData\\Local[^]*?AppData\\Roaming[^]*?storage inspect[^]*?\.paths\[0\][^]*?test_windows_edit\.py/);
  for (const name of ["USERPROFILE", "LOCALAPPDATA", "APPDATA"]) {
    expect(smoke).toContain("$env:" + name + " = $original");
  }
});

test("安装验收限制外部进程等待并标明冷启动、热交接和清理阶段", () => {
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(smoke).not.toMatch(/Start-Process .* -Wait|\.WaitForExit\(\)|^\s*(?:\$\w+ = )?& /m);
  for (const step of ["cold launch", "hot delivery", "speech status", "uninstall"]) {
    expect(smoke).toContain("Invoke-Step '" + step + "'");
  }
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(workflow).toContain("test-windows-step.ps1");
  expect(workflow).toContain("inputs.performance && 40 || 12");
});

test("冷启动输出须关闭，热交接复用同一桌面进程", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(workflow).toContain("windows_pipe_launcher");
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(smoke).toMatch(/hot delivery[^]*?\$instances\.Count -ne 1[^]*?\$instances\[0\]\.Id -ne \$desktop\.Id/);
});

test("安装验收失败时保存内测包，仅精确命中才跳过重新打包", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  const release = workflow.split("\n  installer:")[1];
  expect(release).toContain("actions/cache/restore@");
  expect(release).toContain("failure() && steps.bundle.outcome == 'success'");
  expect(release).toContain("actions/cache/save@");
  expect(release).not.toContain("restore-keys:");
  expect(release).toMatch(/cache-hit != 'true'\s+run: \|\s+\$timer/);
  expect(release).toMatch(/name: Install, exercise packaged binaries and uninstall\s+timeout-minutes:/);
  const excluded = [...release.matchAll(/:\(exclude\)([^'"]+)/g)].map(match => match[1]);
  expect(excluded.sort()).toEqual(["scripts/test-windows-installer.ps1", "scripts/test-windows-step.ps1",
    "scripts/test_windows_asr.py", "scripts/test_windows_edit.py", "scripts/windows-step.ps1"].sort());
});

test("Windows 安装包验证重复安装、断点确认清理和卸载后用户数据", () => {
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(smoke.match(/Invoke-Step 'install' 90/g)).toHaveLength(2);
  expect(smoke).toMatch(/storage downloads .*ConvertFrom-Json[\s\S]*storage downloads --apply --id \$preview.result.token/);
  expect(smoke).toMatch(/Invoke-Step 'uninstall'[\s\S]*Get-FileHash -LiteralPath \$preserved/);
});

test("在隔离目录验收转写和对齐逐项移除、离线恢复后再执行受管转写", () => {
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(smoke).toMatch(/foreach \(\$modelId in 'sensevoice', 'align'\)[\s\S]*components remove --id \$modelId[\s\S]*components install --id \$modelId --input \$offline[\s\S]*'managed transcription'/);
});

test("升级夹具与候选包只编译一次，升级后再验证桌面交接", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8").split("\n  installer:")[1];
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(workflow.match(/cargo build /g)).toHaveLength(1);
  expect(workflow).toContain("upgrade-fixture");
  expect(workflow).toMatch(/-PreviousInstaller .*upgrade-fixture/);
  expect(workflow).not.toMatch(/Copy-Item .*upgrade-fixture.*windows-dist/);
  expect(smoke).toMatch(/\$PreviousInstaller[\s\S]*queue project[\s\S]*Assert-Upgrade[\s\S]*cold launch/);
  expect(smoke).toContain("codex-foreground.json");
  expect(smoke).toContain("win-speech.active");
});
test("Windows 分发前检查真实二进制、许可和未签名渠道", () => {
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(workflow).toMatch(/test-windows-installer.ps1[\s\S]*windows-release.json[\s\S]*SHA256SUMS/);
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(smoke).toContain("Assert-InstalledWindowsBundle");
});

test("同版本重装补回缺失的运行库并重新检查已连接的 CLI", () => {
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(smoke).toMatch(/Checking same-version reinstall[\s\S]*Remove-Item -LiteralPath \$dll[\s\S]*Invoke-Step 'install'[\s\S]*Get-FileHash -LiteralPath \$dll[\s\S]*agent after upgrade/);
});

test("安装器先走 Tauri 的升级模式，再走普通重装，并单独验证临时签名", () => {
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  const workflow = readFileSync(new URL("../.github/workflows/windows-baseline.yml", import.meta.url), "utf8");
  expect(smoke).toMatch(/Invoke-Step 'install' 90 \$Installer '\/S' '\/UPDATE'[\s\S]*Assert-Upgrade[\s\S]*Invoke-Step 'install' 90 \$Installer '\/S' "\/D=/);
  expect(workflow).toContain("test-windows-update.ps1 -Installer");
  expect(workflow).toContain("vars.HATECUT_UPDATER_PUBLIC_KEY");
  expect(workflow).not.toContain("TAURI_SIGNING_PRIVATE_KEY");
});

test("一个正式标签同时构建 Windows 和 Mac，集中签名后只发布一个草稿", () => {
  const read = name => readFileSync(new URL("../.github/workflows/" + name, import.meta.url), "utf8");
  const windows = read("windows-baseline.yml");
  const release = read("macos-public.yml");
  expect(release.split("on:\n")[1].split("permissions:")[0].trim()).toBe(
    "push:\n    tags:\n      - 'v[0-9]+.[0-9]+.[0-9]+'"
  );
  for (const action of ["actions/checkout", "actions/setup-node", "pnpm/action-setup"]) {
    const pins = workflow => workflow.split("uses: " + action + "@").slice(1).map(line => line.slice(0, 40));
    expect(pins(release).length).toBeGreaterThan(0);
    expect(new Set(pins(release))).toEqual(new Set(pins(windows)));
  }
  expect(windows).toContain("workflow_call:");
  expect(windows).toContain("release-nsis-windows-");
  expect(windows).not.toMatch(/contents: write|secrets\.|gh release/);
  expect(release).toContain("uses: ./.github/workflows/windows-baseline.yml");
  expect(release).toContain("needs: [gate, package, windows]");
  expect(release).toContain("needs.windows.result == 'success'");
  for (const arch of ["arm64", "x64", "windows"]) {
    expect(release).toContain("unsigned-" + arch + "-");
    expect(release).toContain("signature-" + arch + "-");
    expect(release).toContain("Sign only verified " + arch + " bytes");
  }
  expect(release.match(/ci_public_macos.py publish/g)).toHaveLength(1);
});

test("冷启动前检查遗留交接，分开诊断响应与领取状态", () => {
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(smoke).toMatch(/Unclaimed request before cold launch[\s\S]*Invoke-Step 'cold launch'/);
  expect(smoke).toContain("responding=$responding");
  expect(smoke).toContain("ageMs=");
  expect(smoke).toContain("$wait.Elapsed.TotalSeconds -lt 45");
  expect(smoke).toContain("!$pendingFiles.Count -and $responding");
});

test("Windows 原生语音构建只取 dependencies 的固定附件并校验缓存", () => {
  const read = name => readFileSync(new URL("./native-speech/" + name, import.meta.url), "utf8");
  const script = read("build-windows-speech.ps1");
  const lock = JSON.parse(read("neutral-speech.lock.json"));
  expect(script).not.toMatch(/raw\.githubusercontent|github\.com\/k2-fsa|\.ortHeader\.url|\$notice\.url/);
  expect(script).toContain("windows-speech-1.13.4-");
  expect(script).toContain("$lock.runtimeCopies");
  expect(script).toContain("Get-FileHash");
  expect(script).toContain("Write-Host");
  expect(lock.tag).toBe("dependencies");
  expect(Object.keys(lock.runtimeCopies).filter(n => /LICENSE$|Notices.txt$/.test(n))).toHaveLength(5);
});

test("独立语音配置使用共享的生产模型", () => {
  const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
  const build = read("./native-speech/build-windows-speech.ps1");
  expect(build).not.toContain("$inputs.onHold.sensevoice.url");
  for (const file of ["model.int8.onnx", "tokens.txt", "align.onnx"]) {
    expect(build).toContain(`Get-ModelAsset '${file}'`);
  }
  expect(read("./native-speech/setup-windows-asr.ps1")).not.toContain("$lock.url");
});

test("独立 DirectML 程序随 Windows 安装包验收，保留 CPU 路径", () => {
  const smoke = readFileSync(new URL("./test-windows-installer.ps1", import.meta.url), "utf8");
  expect(smoke).toContain("directml/podcast-speech.exe");
  expect(smoke).toContain("components select --id directml");
  expect(smoke).toContain("components select --id onnx-cpu");
});

test("DirectML 与 CPU 共用 vswhere 选中的工具链，按实际版本匹配 CMake", () => {
  const read = name => readFileSync(new URL("./native-speech/" + name, import.meta.url), "utf8");
  const cpu = read("build-windows-speech.ps1");
  const gpu = read("build-directml.ps1");
  expect(gpu).not.toMatch(/Visual Studio \d+ \d{4}/);
  expect(cpu).toContain("installationVersion");
  expect(gpu).toContain("cmake -E capabilities");
  expect(gpu).toContain("CMAKE_GENERATOR_INSTANCE=$vs");
  expect(gpu).toContain("'-G',$generator,'-A','x64'");
});

test("DirectML 显式选择与 CPU 一致的动态 MSVC 运行库并用 Release 探测编译器", () => {
  const gpu = readFileSync(new URL("./native-speech/build-directml.ps1", import.meta.url), "utf8");
  expect(gpu).toContain("'-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded$<$<CONFIG:Debug>:Debug>DLL'");
  expect(gpu).toContain("'-DCMAKE_TRY_COMPILE_CONFIGURATION=Release'");
});
