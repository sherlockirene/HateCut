# 第一阶段 · 隔离 macOS 依赖

## 范围与完成条件

本文是源码审计与实施计划。先以 Windows x64 为第二个编译目标，验证桌面与 podcastctl 能共用现有服务。第一阶段交付条件是两端能编译、能用合成素材导入、文字剪辑、重开及导出，缺少语音组件时仍可编辑。这里的“两端”指 macOS 和 Windows 上的桌面与 CLI。Windows 真机播放、完整转写与可安装发行包另设发布门槛。第一阶段不改变 macOS 工程格式、目录、调度、CLI 合同或已签名的发布物，不新增联网服务。

## 耦合清单

路径相对于仓库根，Rust 路径相对于 `src-tauri/src/`。按调用链选取入口，行号用于定位当前版本。下表区分源码已知行为与待验证的系统差异，首次 Windows 检查结果见 A 节。

| 位置 | 现状与影响 | 处置 |
| --- | --- | --- |
| package.json、scripts/source-tools.sh:72、scripts/dev.mjs、.github/workflows/ | dev、test 经过 Bash，自动准备工具校验 Darwin 和 Xcode。现有 macOS 发布流水线不能证明 Windows 构建可用 | A。Windows CI 直接调用固定工具，先取得编译日志 |
| src-tauri/Cargo.toml、lib.rs:96–134、startup/、agent.rs:26 | Objective-C、WebKit、启动诊断与调试用 Unix socket 已有条件编译。单实例与更新插件在启动链注册 | A。保留已有保护，桌面插件在移动端接入前单独处理 |
| distribution.rs:20、components.rs:95、storage/{scoped,projects,selection}.rs | 数据根和清理范围多处拼接 Library/Application Support、Library/Caches。仅改写入路径会让清理和工程登记读错位置 | B。注入同一份目录配置，保留独立的清理校验 |
| storage.rs:71–79、146、232、297、storage/webkit.rs | 核对 .app、Info.plist、codesign，使用 pgrep 和 osascript。WebKit 缓存已有非 Mac 拒绝分支 | B。拆开日常读写、缓存清理、重置和卸载权限 |
| project/deletion.rs:491–514、audio/pcm_cache/cache_files.rs、agent/current.rs | 非 Mac 移废纸篓返回 PROJECT_TRASH。文件身份和防跟随保护有平台分支 | B。保留拒绝路径，验证目录替换与文件占用。禁止以永久删除代替 |
| media/ffmpeg.rs:13–27 | 桌面和 CLI 共用查找器。包含 Homebrew、MacPorts、PATH，包内工具对检查固定无后缀文件名 | C。按目标解析完整工具对，覆盖 Windows .exe |
| audio/pcm_cache/{playback_prefetch,speech_batch}.rs、audio/playback.rs | 缓存发布用 rename，设备输出用 CPAL。文件占用、采样率和设备切换是待测风险 | C。先测再决定是否调整文件句柄生命周期，保持共享渲染器 |
| components.rs:789、861、components/{manifest,worker_bundle,metadata_transport}.rs | 安装入口主动返回 COMPONENT_PLATFORM。清单校验架构，运行时识别 Contents/MacOS，下载调用 /usr/bin/curl | D。按系统和架构验证来源与包，禁止只删除平台判断 |
| scripts/native-speech/worker.mm:1–9、components/coreml.rs、project/speech_jobs.rs:62、speech/worker.rs | 现有 ONNX 路径也经过 macOS 原生 worker，包含 Foundation。另有 Core ML 资格判断和 Rosetta 检测 | D。复用进程协议，独立构建 Windows 执行器。模型可复用不代表程序可运行 |
| github.rs:147、177、243、updates.rs:71、347、522、distribution.rs:97 | gh 搜索、curl、unzip、应用包识别和系统打开操作有 Mac 假设 | D。分开组件下载和应用更新，未支持时禁止启动对应操作 |
| agent/speech_handoff.rs:158、agent/foreground.rs、desktop/{agent_commands,project_commands}.rs | CLI 唤起桌面依赖 open，前台检测有平台分支。打开文本和定位文件已有 notepad.exe、explorer.exe | E。复用现有分支，单测已运行与冷启动交接 |
| src/app/AppShell.tsx、src/features/editor/{useEditorShortcuts.ts,useDraftCommands.tsx} | isTauri() 被当作桌面判断。键盘处理已接受 Ctrl，部分提示固定为 ⌘ | E。按能力显示操作和修饰键，区分浏览器、移动宿主与桌面 |

## 实施顺序与验收

每项先固定现有成功、拒绝和恢复行为，再增加缺失能力的失败测试。整文件移动、内部重构和用户可见变化分开提交。保留单一 Cargo crate，按职责在现有模块内增加实现。每项可独立回退，旧版 Mac 继续使用原发布链。

### A · 建立编译基线

- 用 Windows x64 MSVC runner 读取 .node-version、package.json 的 packageManager 和 rust-toolchain.toml。锁文件安装后直接运行前端类型检查与 Vite 构建，准备 Tauri 资源；沿用现有 macOS CI。先记录以下两条命令的首个失败，再分别修依赖、模块可见性及测试夹具。禁止整组跳过测试。

```sh
cargo check --manifest-path src-tauri/Cargo.toml --locked --lib --bins
cargo check --manifest-path src-tauri/Cargo.toml --locked --tests
```

- 以实际目标编译结果判断阻塞项。区分 cfg! 运行时判断和 #[cfg] 编译隔离。检查生成资源、文件关联、启动参数、第二次启动聚焦。macOS 自动准备继续覆盖旧 Node、中英文环境和 Bash 3.2。

[首次 Windows x64 检查](https://github.com/sherlockirene/HateCut/actions/runs/51498521821) 在 1ed94e8 上通过 TypeScript、Vite 和上述两条 Cargo 检查。发现三条独立 Rust 警告，涉及启动区间报告、事件回调参数与 Unix 测试辅助函数。后续 Windows 基线将未使用变量和死代码视为错误。此检查未链接可执行文件，也未运行测试或启动应用。

### B · 先保证数据位置和删除边界

- 在 distribution 内增加只读目录配置，输入为运行目标、发行标识、系统目录，输出为数据、缓存、组件和资源根。桌面与独立 CLI 均可解析，禁止依赖运行中的窗口。优先评估已锁定的目录库与 Tauri 路径解析结果。Mac 保留三个 BUNDLE 分区，Windows 建议使用 LocalAppData 下的发行标识子目录。解析失败明确报错，不回落到当前目录。
- 先用临时根对照旧 Mac 路径，再替换组件、工程登记与存储清单调用点。清理仍由 Rust 重新核验允许范围、对象身份和锁。未验证 Windows 重解析点、目录替换和回收站语义前，关闭相关破坏性操作。验证预览后替换目录、文件占用、取消、失败重试、外部素材未变化。
- 工程迁移使用现有缺失素材重连流程。将工程副本移到另一根目录，验证中文、空格、盘符、同名不同内容、取消重连、成功重开。禁止按文件名自动绑定。先不迁移数据库字段。

### C · 打通无模型剪辑

- 保留 FFmpeg 和 ffprobe 进程接口、现有 Mac 查找优先级与错误码。Windows 测试夹具提供可信目录下同一发行版的两个程序，按目标补后缀。覆盖工具缺失一个、启动失败、非零退出、路径含空格。发布用工具另验许可、源码和摘要。
- 用同一合成双轨 MKV 和定时字幕分别从桌面命令与 CLI 建独立工程。删除同一句，撤销、重做、保存、重开，比较版本变化、片段源区间、剪后字幕时间和解码后 PCM 帧数与样本。复测取消解码、锁冲突和缓存损坏重建。设备播放单列真机验收，不能由导出通过推断。

### D · 隔离模型与分发，延后发布

- 第一阶段只将组件安装、可用转写后端及更新能力分开判断。不可用时保留既有文稿和任务，桌面给出原因，CLI 沿用现有错误。用错平台同架构包、签名错误、断网和重试验证旧版本仍可用。
- 下一阶段以现有 ONNX CPU 路径做 Windows 原型，先验证语音检测、转写、对齐、标点的依赖和许可。优先复用现有 JSON-lines、16 kHz 输入、分段边界和取消协议。与 Mac ONNX 同素材对照，记录时间戳偏差、识别差异、峰值内存和耗时。未通过前不承诺 GPU 或发布支持。
- 新发行清单将系统、架构、版本、文件名和摘要绑定到签名内容，旧 Mac 包只按原规则在 Mac 接受。比较仓库已有 HTTP 依赖和 Tauri updater 的适用范围，组件下载需保留断点、代理、完整性和失败回滚。安装包另验签名、升级、卸载与用户数据保留。

### E · 前端按实际能力接入

- 在 src/platform 封装现有状态查询，优先从已有服务结果派生可用性和原因。文件定位、转写、更新、回收站、缓存与桌面交接分别判断。Rust 仍逐项验证请求。保留共享编辑器和键盘处理，提示与实际快捷键一致。
- 测试 Mac、Windows、无原生桥接三种环境，覆盖能力缺失、恢复、键盘焦点和已有文稿可编辑。新增 CLI 行为时同步 docs/cli.md、帮助、合同测试和包内 CLI。界面变更执行 pnpm lint:styles、pnpm test、pnpm run build。
- Web 和手机后续复用编辑合同。浏览器需另选本地计算或经认证的远端服务，移动端另验文件授权、触控、音频会话和后台任务。此阶段不引入 HTTP 监听、WASM、移动插件或新的 UI 组件。

## 合并与发布门槛

A 先行，B、C 通过后接入 D、E 的能力判断。每次 Rust 修改执行格式检查、相关模块与 CLI 合同测试，macOS 在前端构建后运行 bash scripts/test-contributor.sh。Windows CI 必须真实运行对应合成素材测试，记录失败命令和产物差异。第一阶段结束时仍将 Windows 标为开发目标，直到干净机器完成安装、转写、设备试听、导出、更新与卸载验证。

相关规格：[媒体运行依赖](2026-12-12-media-runtime-spec.md)、[存储与卸载](2026-12-12-storage-spec.md)、[PCM 缓存](2026-12-15-pcm-storage-boundary-spec.md)、[转写后端](2026-12-17-coreml-speech-provider-spec.md)。

### A 后续 · Windows 可执行文件与运行验收

[6258a95 复验](https://github.com/sherlockirene/HateCut/actions/runs/51500075862) 已通过。下一轮沿用 Windows x64 runner 和 Tauri 内嵌前端，链接调试版桌面与 CLI，验证 CLI 帮助、工程目录保护及跨进程编辑与撤销。复用 project_folder_cli、collaboration 和 PowerShell 进程 API，无需新增依赖。桌面只启动一个实例，要求找到可响应的主窗口并持续存活，超时或提前退出均失败，结束后只清理本次进程。独立报告桌面和 CLI 失败。此轮不验证页面内容、音频设备、安装包或签名。

### A 回归 · Windows 创建工程的返回路径

[首次运行验收](https://github.com/sherlockirene/HateCut/actions/runs/51500882493) 中桌面窗口、CLI 帮助和 5 项协作测试通过。工程目录测试 2 项失败，Windows 临时目录的短名称被展开，且返回路径增加了扩展长度前缀。目录模式沿用共享服务生成的绝对路径，保持选定目录的写法和净化后的工程名。保留原始精确断言，另验返回路径与规范路径对应同一 projectId。macOS 也复现了 /var 被展开为 /private/var 的同类问题，两端共用同一规则。

### B · 目录与只读安全验收

[Windows 运行复验](https://github.com/sherlockirene/HateCut/actions/runs/51503009718) 的窗口、CLI 和 8 个用例均通过。复用 Tauri 已锁定的 dirs 库读取 Windows LocalAppData，按发行标识分区。保留 Mac 原数据、缓存目录和外部 Codex 安装位置。Windows 桌面和 CLI 的 storage inspect 共用只读清单，仅汇总本发行版管理的目录，清理、重置、卸载均拒绝。不得跟随目录联接，不依赖环境变量覆盖系统目录。测试只在临时根构造目录联接、目录替换和外部哨兵文件。

### C · Windows 媒体工具与剪辑回归

[B 阶段复验](https://github.com/sherlockirene/HateCut/actions/runs/51506747259) 通过 14 项测试。沿用 Rust 共享 FFmpeg 进程接口，Windows 优先查找可执行文件旁 PodcastMedia，其次查找 PATH 中的绝对目录。只选择同目录完整的 ffmpeg.exe 和 ffprobe.exe，不拼接两个残缺安装。Windows 尚无签名媒体组件，独立工具不申请 Mac 组件目录锁。Mac 查找顺序与组件使用锁不变。

CI 在临时目录使用 [WinGet 清单](https://github.com/microsoft/winget-pkgs/blob/master/manifests/g/Gyan/FFmpeg/Essentials/8.1.1/Gyan.FFmpeg.Essentials.installer.yaml) 固定的 Gyan Essentials 8.1.1 和 SHA-256，核对发布资产摘要。仅用作测试依赖，不进入产品分发。复用 media_cli 的多轨 MKV、SRT、源轨与成片导出、试听、撤销及工程打包重连测试。另在隔离 PATH 下验证缺件与恢复。音频设备、跨盘迁移和分发许可单独验收。

### D · Windows 首版能力边界

[C 阶段](https://github.com/sherlockirene/HateCut/actions/runs/51509356736) 通过 24 项 Rust 测试和工具缺件恢复。复用现有组件行错误、语音配置和禁用更新响应，不引入新 UI 或推理依赖。Windows 未提供受管模型和应用更新包。列表仅返回不可用状态，不能读写或执行 macOS 安装目录、解析外部清单或发起下载。独立 FFmpeg 不计为已安装组件。保留用户配置的 JSON Lines 适配器。缺配置或配置解析失败时保留排队任务、文稿和版本，重试不触发安装。Mac 继续使用原有签名、选择与更新流程。

### E · 按宿主能力展示操作

[D 阶段](https://github.com/sherlockirene/HateCut/actions/runs/51511276086) 通过 28 项 Rust 测试。复用现有 React Context、组件管理对话框、项目菜单、存储清单和字幕导入回调，无需新 UI 依赖。Tauri 桥接和宿主系统共同决定桌面入口，系统标识仅作展示判断，Rust 继续执行权限校验。Windows 保留只读存储、独立 FFmpeg 使用说明、字幕导入和自配语音重试，隐藏不支持的操作。后端返回 COMPONENT_PLATFORM 时停止查询下载源。浏览器本地项目仍可清缓存和删除。按键提示随键盘平台切换，不更改按键处理。验收覆盖 Mac、Windows、移动宿主和浏览器、组件不可用与再次打开恢复。

## F 阶段 Windows x64 内测安装包

沿用 Tauri 自带 NSIS 和现有 CLI，按当前用户安装。仅上传 Actions 内测产物和 SHA256，不签名、不发布更新。随包提供独立编译的 LGPL FFmpeg 与 ffprobe、许可和构建说明，源码与安装包一起下载。测试用 Essentials 不得进入安装包。

在独立 Windows runner 静默安装到含空格的目录，清除 PATH 中的媒体工具后验证 CLI 帮助、示例探测、实际解码及桌面窗口响应，静默卸载并检查程序文件已移除。保留 A–E 回归，分开缓存调试与发布依赖、媒体编译结果和测试下载；同分支只保留最新任务。后续在实体机验收升级与文件关联。

## G 阶段 Windows 实机反馈与回归

复用现有语音状态、字幕导入、原音面板和 CLI，不新增控件库或模型。Windows 语音配置不可用时区分转写和对齐，其他错误保持原始详情。句内缺边界不猜测时间、不自动恢复整段，单段引导用户试听并手动选择原音。安装后在中文空格路径使用隔离的 PATH，验证导入、字幕、删改、拒绝无边界恢复、按帧恢复、重开、试听、导出和源文件校验。先前版本实机已打开示例、删除并试听。

### 实机复核清单

- [ ] 记录 Windows 版本、CPU、内存、缩放与音频设备。在普通用户下覆盖安装，检查旧工程、最近列表和 .podedit 双击打开，应用仅一个窗口。
- [ ] 100%、150%、200% 缩放及跨屏拖动，检查波形与选区对齐、弹层可见、深浅色焦点和中文输入法。核对 Ctrl+Z、重做、空格试听。
- [ ] 示例删去整句，选句内几字恢复。无对齐时检查内容未变，单段拖选原音试听后恢复，核对两侧、撤销和重开。整段恢复另测。
- [ ] 导入自己的 MP3、M4A、WAV，确认无模型时可试听，导入配套 SRT 后文字可剪、重开不丢。若有自配适配器，再验证转写、暂停、重试和字级对齐。
- [ ] 扬声器、有线和蓝牙耳机切换、拔插、睡眠唤醒后继续试听，检查跳播、爆音、延迟和播放头同步。
- [ ] 用 1–2 小时真实访谈快速跳转首中尾、跨段剪辑并整集导出，记录首播等待、峰值内存和导出时间，抽听接缝并核对时长。
- [ ] 用副本测试外接盘断开、重连、只读目录与磁盘空间不足。核对提示、原件及工程完整性，卸载后检查用户工程仍在。

## G2 · Windows 本地语音识别

沿用 scripts/speech-worker.py、SenseVoiceSmall INT8、sherpa-onnx CPU 和 JSON Lines 接口。独立脚本在用户选择后从上游取得固定摘要的模型并准备隔离 Python 环境，CI 仅缓存校验过的归档，安装包不分发权重。显式 asrOnly 配置仅转写，未配置 align 的普通文档仍应拒绝。保留句级时间，不自动排入缺失的字级模型，不覆盖手工字幕或旧配置。首次配置先验证本地加载。桌面与 CLI 使用同一队列，Windows 用安装后的程序、中文路径和真实示例前九秒验收，检查中文关键词、无伪造字级时间和重开不重复。字级对齐另列 G3。

## G2.1 · Windows 原生 ONNX 推理

复用 macOS sherpa-onnx C API 配置、解码、分段及 Rust JSON Lines 调度。Windows 以固定版本 nlohmann/json 处理 UTF-8，用宽路径读入音频。随 NSIS 安装原生进程、运行库、许可和 PowerShell 模型准备脚本。仅从上游获取既有摘要的权重，验证后本机加载成功才创建配置，不覆盖自配适配器。保留旧版配置优先级。测试环境可以用 Python 驱动 CLI，实际子进程仅保留 System32 并验证所选程序。对照原 Mac 程序验证相同音频的分段文字及时间，另测跨窗和异常输入。字级对齐仍在 G3。

## G3 · Windows 原生字级对齐

复用已发布的 fa-zh align.onnx、ONNX Runtime C API、Mac CIF 阈值和时间偏移，Windows 与 macOS 共用张量推理及字界计算。沿用 Rust 的边界校验和事务，不猜测缺失时间，不修改原始录音。配置脚本验证压缩和解压摘要，先加载两套模型再写配置；保留仅转写选项，不覆盖现有配置。验收覆盖真实中文录音转写对齐、按字删除、删痕中间选字恢复、帧数及剩余文字，验证无模型时拒绝不安全恢复。

## G4 · Windows 应用内管理模型

复用 ComponentManager、已有 Tauri 与 CLI components 入口、Rust Transfer、SHA256、GZip、组件锁和本地推理进程。Windows 安装版从仓库已固定的生产依赖清单只取 SenseVoiceSmall、词表及 fa-zh。查看列表不联网，用户点击安装后自动下载、核验、试加载两模型，成功后启用并继续当前任务。显示下载进度、修复与确认移除。保留外部配置优先级、工程、独立 FFmpeg 和 macOS 管理流程；不允许从指定源安装 Windows 模型。验收覆盖离线列表、失败重试、已有配置、安装、实际剪辑、移除，Windows 不要求用户执行脚本。

## H2 至 H4 · Windows 编辑与工程维护

沿用 sherpa-onnx 的 CT-Transformer、生产锁文件、组件传输与 Rust 标点队列，不重写断句规则。旧的两模型安装仍能识别与对齐，用户确认修复后补齐标点。验收检查真实中文标点、按字剪辑和完整恢复。工程清理沿用 Maintenance、缓存文件白名单和 Stamp，Win32 文件句柄确认身份后仅清理可再生文件。共享的删除预览仍须检查占用、目录归属及令牌；回收站必须支持可恢复移动，禁止失败后永久删除。桌面按已实现能力开放入口，不扩大重置和卸载范围。

## H5 · 桌面一致性审计

| 场景 | 共用行为与验证 | 保留差异 |
| --- | --- | --- |
| 首页工程 | 同一菜单、删除预览与确认。失败保留最近记录。外部目录仅回收工程文件 | Windows 使用回收站，Mac 使用废纸篓 |
| 存储 | 单工程释放、存储面板选项预览、占用保护 | Windows 应用数据仅盘点，未开放重置及卸载 |
| 模型 | 共用列表、来源、状态、原生标点、字级编辑与恢复 | Windows 三项一起启用，保留字幕导入和自定义配置。Mac 支持独立组件及 Core ML，参考模型授权只在支持该目录的宿主显示 |
| 快捷键 | 打开、剪贴、撤销和重做保留输入框与输入法行为 | Windows 用 Ctrl，Mac 用 Command |
| 系统集成 | 查看项目位置、导入和导出 | Windows 不显示应用内自动更新和 Codex 前台开关 |

Windows 在临时工程中验证回收前检查、令牌失效、文件占用与回调拒绝。实机另用可丢弃的副本验证取消、成功回收、从系统回收站还原后重开，核对共享目录的邻近文件保持原位。macOS 复核废纸篓确认提示和取消操作。页面自动化只验证状态和交互，未对两个平台做像素比对。
