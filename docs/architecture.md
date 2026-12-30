# 架构约定

提供可以用文字操作的媒体剪辑基础能力。桌面和本地 CLI 共用一个编辑服务。产品覆盖从整集选材、结构重组、局部精修到组装另一版成片的整个剪辑过程。桌面版支持 macOS Intel、Apple Silicon 和 Windows x64。

| 组件 | 职责 |
| --- | --- |
| Tauri 2 + React/TypeScript + Vite | 查看素材与序列、全文阅读和搜索、选择编辑范围、试听和任务状态 |
| Rust | 项目与编辑事务、范围和版本校验、源时间映射、任务调度。桌面和本地 CLI 共用 |
| SQLite | 持久化素材引用、对齐稿、序列与版本、任务进度及产物索引 |
| FFmpeg | 媒体探测、解码及 WAV/RF64 封装。剪后 PCM 由 Rust 共享渲染器按块产生 |
| CPAL、Rubato、rtrb | 设备输出、后台采样率转换、有界单生产者单消费者缓冲 |
| 本地语音模型适配层 | 语音检测、转写和给定文本强制对齐。模型通过真实素材和分发测试选型 |

Windows 桌面和 CLI 经 `components/standalone.rs` 检测随包推理程序，存在时由 `components/windows.rs` 按项管理转写、对齐、语音检测和标点模型，离线目录只读取内置清单匹配的原始模型，否则返回不可用状态。用户自配转写仍沿用 JSON Lines 适配器。首页与工程页通过 `useSpeechDownload.ts` 订阅同一安装任务，复用 ComponentManager 的模型列表和详情。应用更新由 `updates.rs` 共用版本选择、进度、签名校验和 Tauri 安装流程。同一个 vX.Y.Z 正式发布中，Windows 选 x64 NSIS 和配套签名，macOS 按架构选原 ZIP。应用和组件下载经 `github::system_curl` 在 Windows 隐藏控制台，独立 FFmpeg 按 `media/ffmpeg.rs` 查找。

## 自动精剪与外部建议审阅

`features/editor/suggestions/SuggestionsDialog.tsx` 通过 `platform/suggestions.ts` 调用桌面命令或已配对的 HTTP 路由。CLI 的 `document suggestions` 和两种宿主都使用 `project/suggestions.rs`。建议引用现有字典类别与文稿操作，独立于旧的整批意向。文稿侧的必留保护和段落重定位在 `manuscript/suggestions.rs`，预览、试听和提交共用 `project/manuscript.rs`。历史记录表示用户已经做过的决定，和撤销栈、快照恢复分开。参见[建议中心规格](spec/2026-12-29-suggestions-spec.md)。

[自动精剪](spec/2026-12-30-direct-fine-edit-spec.md) 使用 FineEditDialog 和状态栏共享任务。project/suggestions/direct.rs 在同一工程版本上分批收集字级范围、一次提交 DeleteRanges，提交前复查编辑权、任务票据和版本。外部建议按需进入 SuggestionsDialog，旧 analyze 仍可提交建议。`manuscript/fine_edit.rs` 识别候选，`project/suggestions/direct.rs` 的 Scan 为分析与直接精剪统一检查必留标记、主轨、静音和手动恢复区间。单轨句级字幕允许人工审阅，直接删字要求字级时间。新写入的建议通过 generated 字段区分来源，只有旧记录回退到批次名判断。详见[发布一致性规格](spec/2026-12-31-release-consistency-spec.md)。静音判定复用 `project/speech_jobs/quiet.rs`。主序列在 `timeline/smoothing.rs` 定位剪口，在 `wave/smoothing.rs` 按绝对帧应用增益窗。

## 目录与依赖规范

### 仓库地图（现在）

| 入口 | 负责什么 |
| --- | --- |
| `src/main.tsx`、`src/app/AppShell.tsx` | React 启动、应用组装与页面切换。浏览器和桌面在同一套界面上接不同入口。`platform/hostCapabilities.ts` 结合原生桥接、平台和浏览器标识选择可见操作与快捷键提示。组件分发以 Rust 返回的 COMPONENT_PLATFORM 为准。 |
| `src/features/` | `projects`：首页、导入、存储；`components`：模型与组件管理（不是通用组件库）；`editor`：编辑工作区；`manuscript`：文稿、对齐/复核与剪辑痕迹；`timeline`：时间线与波形视图；`playback`：播放与跟随；`updates`：更新。 |
| `src/platform/`、`src/shared/` | 前者封装原生业务命令和通道，并管理文件选择和浏览器存储；后者保留跨功能数据合同、共用投影、`theme/`、`confirmation/`。产品组件和 Hook 不直接调用 Tauri 业务命令。 |
| `src-tauri/src/` | `main.rs`/`lib.rs` 启动与注册；`desktop/`、`bin/podcastctl.rs` 是两种入口；两者共享 `project/` 事务与 `editing/` 规则。`audio/`、`media/`、`speech/` 分别负责渲染/缓存/设备、素材探测、语音协议。另有组件、存储、启动和性能诊断模块。 |
| `src-tauri/tests/`、`src-tauri/capabilities/`、`src-tauri/icons/` | 前者是跨模块与 CLI 契约测试；后两者与 `tauri.conf.json` 一起维护桌面权限、图标和打包配置。 |
| `scripts/`、`.storybook/`、`.github/workflows/` | 运行时适配脚本、本地开发、诊断和发布入口；静态预览配置；CI 入口。原生语音工具在 `scripts/native-speech/`。不要在迁移前端时改这些入口的协议或位置。 |
| `docs/`、`skills/podcast-edit/` | 架构、维护、CLI 与 `docs/spec/` 功能规格；Agent 剪辑技能。规格附件在 `docs/spec/assets/`，是否可公开由维护者逐项核对清单，不能按目录推断。 |
| 根目录、`public/` | `index.html` 是网页入口，`app-icon.png` 是产品图标源图；Vite/TS 配置、依赖清单和锁文件留根目录。`public/` 当前仅跟踪占位，不用于产品代码或静态预览素材。 |

### 前端文件与命名

- `src/` 根只保留入口 `main.tsx` 和 `vite-env.d.ts`。其余归 `app/`、`features/<功能>/`、`platform/` 或 `shared/`。目录用小写英文，复合名用连字符；不建通用 `utils/` 或 `partN/`。
- 组件用 `EditorToolbar.tsx`；Hook 用 `useMainDocument.ts`（含 JSX 用 `.tsx`）；普通 TS 用 `lowerCamelCase.ts`。声明用 `.d.ts`，样式和组件就近。`platform/` 不放产品视图。
- 测试用 `.test.ts` / `.test.tsx`；当前 Storybook 只发现 `.stories.tsx`。测试和预览留在所属功能旁，场景名不必等于某个组件名。
- `pnpm test` 和前端 CI 检查工作树 `src/` 的前端位置、命名，以及已归类的文稿、项目导入、存储与最近列表、编辑器文件。对已划分的目录检查是否多嵌了一层；规则不猜测新文件的业务归属。快速运行 `pnpm test scripts/frontend-layout.test.mjs`。检查包含未忽略的新文件，排除已删除项、忽略的预览和产物；无 Git 元数据的归档只运行规则用例。诊断给路径、规则和改法。规则不猜业务归属，也不强制 Rust、脚本和文档改名；新增例外须逐路径说明。
- 单一职责仍可平铺；出现成组的行为、组件和测试再加一层功能目录，不统一建 `ui/`、`hooks/` 或 `components/`。只有多个功能已共享且语义一致才提到 `shared/`。Rust 入口与私有子模块沿用 `name.rs` 和同级 `name/`。

### Rust、脚本与文档归属

- Rust 手写 `src-tauri/src/`、`tests/`、`examples/`、`benches/` 的文件和模块目录用 `snake_case`，名字说明职责。Cargo 的 `build.rs`、`lib.rs`、`main.rs`、`mod.rs` 和公开 CLI 入口 `bin/podcastctl.rs` 按原契约留置，不是可随意改名的业务文件。
- `scripts/` 根保留开发、验证和发布入口；成组的点击诊断放 `scripts/editor-click/`，语音原生工具和适配放 `scripts/native-speech/`，独立夹具放其 `test/`。JavaScript、Shell 等用小写加连字符；需导入的 Python 用 `snake_case`，命令式 Python 可以沿用小写连字符。精准校验已归类的脚本，不凭通用名推断归属。
- `docs/` 根的常驻说明用小写加连字符；新规格直接放 `docs/spec/YYYY-MM-DD-topic-spec.md`，附件放 `docs/spec/assets/`。守卫保留已有引用的 5 个历史路径：项目基线、Skill 评估、点击基线、语音矩阵和启动记录。它们不是新文件的命名模板。
- `pnpm test scripts/repository-layout.test.mjs` 检查 Git 列出的对应路径，包括未忽略的新文件。路径检查只判断能从路径确定的规则，不替代 Cargo 的模块编译检查。同一套测试还检查 `src/`、手写 Rust 与测试、`scripts/`、`.storybook/` 和根 Vite/样式配置的源码行数（上限 1,000 行，800 行复核职责）；不计数据、文档、忽略目录和生成声明。不合规项报告路径、规则和改法。


### Rust 工具链与回归

- `rust-toolchain.toml` 固定开发和 CI 的 Rust 工具链及 rustfmt、Clippy。项目使用 Edition 2024；固定工具链不是对更早 Rust 版本的兼容承诺。
- 只检查格式用 `cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check`。常规 CI 单独运行它，并显式检查 `tests/media_cli/` 的 `include!` 文件，不需要编译桌面。Clippy 使用默认 lint，有警告即失败；只允许为具体函数或类型注明理由，不做整 crate 忽略。
- macOS 从仓库根运行 `pnpm run build` 后执行 `bash scripts/test-contributor.sh`（需要 `.node-version` 指定的 Node、FFmpeg 和 ffprobe）。与 GitHub 的 ARM、Intel 两个 macOS 检查走同一入口：默认配置跑 Rust 核心和真实 `podcastctl` 合成项目回归；启动诊断检查编译及模拟运行时，编辑计时和桌面内置页面检查编译，ARM 额外检查语音性能预览开关。不会启动设备、运行长音频基准、打包、签名或发布。
- 默认入口取齐锁文件依赖后，在空 HOME 中离线运行，只允许本机回环测试替身。`--cached` 使用已有 Cargo 依赖缓存，只有显式设置 `CARGO_TARGET_DIR` 时才复用构建目录；不下载新依赖。CI 仍保留私仓 macOS 检查仅手动触发的策略。

### 呈现与流程边界

- `*View.tsx` 以 props 获取数据和回调，负责展示；局部焦点、展开/收起和纯格式化可以留在 View。不在 View 中读取平台数据或发起业务流程；`import type` 只描述 props 合同，不产生运行时依赖。
- `*Page.tsx` / `*Dialog.tsx` 组装页面或模态，并按需调用 `useX.ts` 流程 Hook。不是所有 Hook 都负责业务：普通 React Hook、只处理局部交互的 Hook 可以在 View 使用。纯逻辑文件以动作和对象命名，例如 `formatStorageSize.ts`、`validateSelection.ts`；不要求现有小组件改名或一律加 `View`。
- `pnpm test scripts/view-boundary.test.mjs` 检查工作树的 `*View.tsx`。按 TypeScript 配置解析相对路径与已配置的别名，检查静态导入/转发以及字面 `import()` / `require()`。禁止依赖 `platform/`、直接引入 Tauri，以及从有直接原生依赖的模块引入 `useX` 导出；另外明确识别少数通过回调执行编辑、复核、播放的业务 Hook（见守卫中的 `callbackFlows`）。
- 测试和 Storybook 不按 `View` 检查，同一模块明确导出的纯计算不因 Hook 得名而受限。守卫解析实际导出符号及静态转发，不推测任意组件的内部依赖或动态构造的模块名。报错时把流程移到父级，再通过 props 传入视图。
- 同一组测试检查运行时依赖方向：`shared/` 不加载 `platform/`、`features/` 或 `app/`；`platform/` 不加载功能或应用页面。可静态解析的别名、转发、字面 `import()` 和 `require()` 同样受限。显式的 `import type` / `export type` 不产生运行时依赖，允许旧浏览器合同使用。该规则不替代整图循环依赖检查。

### 原生调用边界

新增 Tauri 接入放在 `src/platform/`，以有业务含义的窄接口供页面与 Hook 调用；不要转发通用 `invoke` 让页面重新拼原生协议。视图测试可模拟适配层，原生契约测试模拟 Tauri。

`pnpm test` 和前端 CI 解析当前工作树源码。检查直接引入、动态导入/require、Tauri 全局和相应调用；残留清单只允许既有环境探测和测试模拟，精确绑定文件、原生模块、导入或调用项及次数。不能给生产业务直调开新例外，也不能借测试或 Storybook 加宽规则；迁走旧模拟后删除相应记录。快速运行 `pnpm test scripts/native-boundary.test.mjs`。

检查复用文件位置守卫的 Git 范围（已跟踪及未忽略的新文件，不读私有/构建目录）。无 Git 元数据的源码归档仍运行规则测试，不扫描整树。它检查可静态识别的依赖和命令名，不做全程序的数据流推断，也不替代原生权限或业务协议测试。

### 当前关键边界

- 网页主序列试听在 `platform/browserPlayback.ts` 分块预取、解码和调度。主机用共享时间线渲染 WAV，`remote/preview.rs` 仅将网页连续试听转换为 Ogg Opus。见[网页试听](spec/2026-12-29-remote-playback-spec.md)。
- `features/playback/audioSession.ts` 管理 Web Audio 请求取消、播放节点和上下文释放。普通播放与剪口试听各持有独立实例，分别负责片段拼接与进度跟踪、局部 WAV 请求与解码。
- `features/editor/App.tsx` 组装正文、工具栏与时间线。`SharedSourceEditor.tsx` 接线工程、素材与版本选择，不持有原生播放会话；`editor/playback/useNativePlaybackSession.ts` 负责原生播放请求、停止、状态轮询、位置和重试，经 `platform/nativePlayback.ts` 接入既有命令。 `useNativePlaybackCache.ts` 则负责读绿线就绪区间和投影，播放通知与定时读取不抢占同一在途查询。两处入口、全工作台样式及只依赖其上下文的剪辑快捷键、试剪命令、原生播放接线留在编辑器根。浏览器侧播放器与播放跟随见 `features/playback/useEditorPlayback.ts`。
- `editor/media/` 分管素材清单轮询（`useProjectAssetInventory`）、波形批次与在途通道（`useEditorWaveforms`）、原音短试听和临时 URL（`useSourceAudition`），通过 `platform/nativeEditorMedia.ts` 接入。路由用工程路径标识工作台，旧波形和试听结果不能更新新工程。波形峰值不是绿线所用的播放 PCM。
- `features/editor/` 的 `workspace/` 放分栏、侧栏、工具栏、播放控制及工作台预览；`sessions/` 放进出工程、快照与会话审阅；`activity/` 放 CLI 执行动效和诊断。语音任务本身仍在 `manuscript/speech/`，详细性能面板由 `editor/activity/SpeechPerformance.tsx` 提供。
- `features/agent-guide/` 提供首页与编辑器共用的 Codex 指南、阶段建议和示例提示。剪贴板写入经过 `platform/nativeEditorHandoff.ts`；指南不接管工程交接或语音队列。
- `features/manuscript/` 按职责查看：`document/` 是正文、投影和同步；`selection/` 是选区、选区工具和段落移动；`annotations/` 是大纲、标记和情绪呈现；`speech/` 是语音任务、对齐和人工复核；`traces/` 是剪辑痕迹与移动链接。相关样式、测试和预览就近放置。
- `features/projects/import/` 的表单负责输入、配对与反馈，`platform/nativeProjectImport.ts` 接入选择器、拖入订阅和媒体探测；`AppShell` 接线新建路径，`nativeProjects.ts` 持有新建协议。追加已有工程归 `editor/media/useEditorMediaImport.ts`。已有工程批量导入不是一次事务：后项失败仍保留先前已提交的素材；新建工程失败仍清理本次新建目录。
- `features/projects/recent/projectMenu.ts` 计算项目与缓存菜单的可见空间和按键导航位置，ProjectHome 负责菜单开关、焦点恢复和事件订阅。
- `features/projects/relink/` 的 View 展示缺失文件，Hook 管取消、暂时打开、找回和重新打开；`recent/manageRecentProject.ts` 管改名、移除、清缓存和另存后的最近记录。保留原单次确认与删除令牌，不让 View 执行写入。
- `editor/sessions/saveVersionedTimelineEdit.ts` 保留原编辑版本和忙重试，`platform/nativeManuscript.ts` 管桌面时间线写入和文字编辑回执。源轨文稿读取和过期写回过滤归 `editor/media/useSourceTrackDocument.ts`，原生读取、标记、结构命令由 `nativeEditorMedia.ts` 适配。原生拒绝旧版本或无效字 ID 时，不更改已有波形或文稿；撤销冲突保持当前范围，提交后才读回新版本。
- `platform/nativeProjects.ts` 核验工程、读取缺失素材信息、接入系统打开事件和活跃工程标记；`AppShell` 决定何时挂载、何时切回首页，以及如何提示。开发演示不进入真实最近记录。
- `manuscript/speech/speechSession.ts` 串行任务写入并淘汰过期读回；`nativeSpeechQueue.ts` 封装进度、句子复核和队列协议；`nativeSpeechWorker.ts` 负责工作进程事件通道及租约、焦点、播放预算传输。前端 `useSpeechJobs.ts` 仍拥有轮询、计时和文稿版本发布；`useProjectExit.tsx` 拥有退回首页的确认与继续/暂停，`nativeProjectAudio.ts` 只接收会话号和选择。Rust 仍决定何时真正取消后台任务。
- `features/projects/SkillVersionPopover.tsx` 用于首页「连接 Codex」的版本卡，Storybook 复用正式组件。平台桥只转发状态、打开、恢复和显式安装。Rust `agent/skill_version.rs` 与 CLI 共用只读摘要检查、安装锁和限域备份，不把 Skill 正文传给页面。
- `features/projects/recent/` 按列表刷新和显示分工：`useRecentProjects` 先交付基础项目，再经 `platform/nativeProjects.ts` 补齐缓存与标题；`RecentProjectsView` 用 props 呈现列表和转发操作。`AppShell` 仍决定何时加载、维护路由和原生文件打开订阅；`ProjectHome` 保留菜单、确认和首页诊断。
- `features/projects/storage/` 负责存储与卸载：`StorageDialog` 管原生模态和焦点，`StoragePlanView` 显示清单，`useStorageDialog` 管预览、确认与刷新的顺序。`platform/nativeStorage.ts` 适配 `storage_action` 请求与返回类型，原生仍是令牌和实际清理的权威。 `distribution::AppDirs` 解析发行版数据目录。Windows 桌面与 CLI 共用 LocalAppData 盘点和 storage/optional.rs 的断点清理，components/windows.rs 提供受管目录与固定清单路径。桌面另通过 storage/projects.rs 和 storage/selection.rs 清理已登记的工程缓存。PCM 读取、桌面交接和离线模型读取共用 storage::open_regular。storage/windows_file.rs 按句柄核对文件身份并限制删除范围，拒绝目录联接、硬链接和替换后的文件。macOS 公开参考版与正式版由原生 `storage/scoped.rs` 盘点各自目录，旧版清理兼容路径不共享。
- 首页「体验示例」由用户主动打开。`project/intro_demo.rs` 从内置录音和时间表创建独立工程，沿用正常标记、剪辑、快照和导出服务；不把带本机路径的数据库打进应用。它与开发期的测试信号演示无关。
- 文稿同步：`SharedSourceEditor` 接收轮询和语音通知，`manuscript/document/useMainDocument.ts` 按工程、版本合并读取，增量断档才重读整稿。`platform/nativeManuscript.ts` 适配原生文稿协议，删字/历史重试复用原操作 ID。CLI 与界面都读 Rust 已提交的数据。见[文稿同步规格](spec/2026-12-15-manuscript-sync-spec.md)。
- `project/store.rs` 管工程与 SQLite 事务，`history.rs` 管撤销与重做，`files.rs` 管工程文件，`snapshots.rs` 管工程快照。`track_documents.rs` 管轨道文稿。`editing/manuscript_projection.rs` 生成桌面与 CLI 共用的主序列文稿投影，`project/render.rs` 协调试听与导出。`live.rs` 是兼容导出，不是第二套引擎。

保持小功能平铺。之后迁移文件也须同步导入、测试替身、样式和预览路径，并在旧、新位置跑同名用例。Rust、维护脚本和历史规格不随前端重排。见[早期目录迁移规格](spec/2026-12-08-repository-layout-spec.md)。

## 整理验收与剩余边界

此轮验收核对 605 个跟踪文件（前端 `src/` 230、Rust/Tauri 160、文档和附件 99、脚本 82，其余为 CI、预览、Skill 和根配置）。行数守卫覆盖 459 个手写代码、样式和测试文件，均低于 1,000 行。9 个达到 800 行的文件按职责复核：最长的生产模块是 `components.rs`（963 行），前端最长的是共用合成夹具的 `SharedSourceEditor.test.tsx`（865 行）。音频缓存、音频设备与版本事务的短小边界优先于按行数拆分。

- 普通 `pnpm test` 检查目录、命名、千行上限、View、生产原生接入和运行时依赖方向；TypeScript、样式、前端构建与静态 Storybook 分开验证。Rust/CLI 使用合成素材覆盖版本、轨道编辑、失败和回滚。
- 未改动 Rust 项目事务、原生命令、同步节奏和业务输出。待打开项目槽只在赋值或取走路径时持有锁；模拟故障可重现锁中毒后拒绝取走旧路径的现有行为。本轮不静默忽略中毒或恢复未验证的状态；将来若要改成可重试错误，单独约定待处理路径和页面反馈。模拟原生契约的测试不证明真实模型安装、更新签名、macOS 播放设备或发布渠道；这些应各自验收。本地公开候选清单不代表发布授权。

### 原生兼容清单逐项归类

`scripts/native-legacy.json` 精确列出 7 个文件、24 条导入/调用/测试替身记录，不是 24 个原生命令。业务生产命令无豁免；测试会拒绝向清单加入新的生产条目，已无效的旧条目也必须删除。

| 文件或职责 | 条目 | 保留原因 |
| --- | ---: | --- |
| `app/AppShell.tsx` | 2 | `isTauri` 的导入与调用，探测原生桥接，配合宿主能力判断桌面入口，不发出原生业务请求。 |
| `SharedSourceEditor.test.tsx`、`SpeechPerformance.test.tsx`、`StorageDialogFlow.test.tsx` | 10 | 已有回归直接模拟原生边界，产品不加载。 |
| `ProjectOpening.stories.tsx`、`ProjectSnapshots.stories.tsx`、`WorkbenchPreview.stories.tsx` | 12 | 展示工作流所需的旧 Storybook 模拟，产品不加载。 |

- 组件与模型操作在 `nativeComponents.ts`；查询、下载、安装与重启在 `nativeUpdates.ts`，各页面保留原交互和错误提示。
- 快照在 `nativeProjectSnapshots.ts`，PCM 全量补全及订阅在 `nativePlayback.ts`。诊断、按需性能采集和常驻任务计时共用 `nativeEditorDiagnostics.ts` 的协议入口，不共用开关。会话在 `nativeLiveProjects.ts`；当前普通路由不传入 `liveSession`，兼容 Hook 及其它原生审批入口按原契约保留。
- WAV 导出、语音人工复核和 Agent 交接由 `nativeWavExport.ts`、`nativeSpeechReview.ts`、`nativeEditorHandoff.ts` 适配。独立轨波形前端在现有路由有互斥条件：编辑器只有配对源轨才有单独素材 ID，但波形读取分支排除了配对轨。没有为了消除直连而启用或删除这个分支；`nativeEditorMedia.ts` 保留协议，Rust/CLI 的独立轨命令继续有回归。

Rust 保留项目创建、导入、复制和重连的现有事务边界。`live.rs` 是兼容导出；`scripts/editor-click/report.mjs`、`scripts/native-speech/export.py` 在各自目录有明确上下文，不为统一字面风格改名。

测试目录的 `media_cli.rs` 是刻意保留的集成入口；`media_cli/` 按来源与资料、轨道编辑、播放缓存、时间线、文稿编辑、语音队列、模型和复核分组，共用合成夹具。用 `include!` 保持同一测试 crate 及原测试名，旧的 `cargo test --test media_cli <用例名> -- --exact` 可以继续运行。组件测试移出后仍保留原有模块筛选名。这些不是业务代码的分层例外。

## 源素材、文字和序列

- 一个项目可以有多个音频素材与多个剪辑序列。源素材和源时间轴保持原样。没有字幕时先本地转写；已有文本和句级 SRT 可作为对齐参照。
- 对齐稿给每个可编辑文字单元稳定标识与源位置，记录不确定区间。任意范围可加标记。内容标记锚定在源素材，随素材在剪后稿投影。结构标记锚定在序列，三级章节可按父子关系嵌套，同级互不重叠。局部校正有独立的对齐版本，程序保留未匹配音频和原文。见[正文、树状大纲与音文联动](spec/2026-12-07-transcript-outline-spec.md)。
- 序列保存有序的源时间区间。区间以素材标识、整数起止时间和半开边界表达。一个源片段可重复使用，每次在序列里出现都有自己的标识。粗剪、段落重排、字级删减和跨素材集锦复用这一模型。
- 编辑序列的剪后稿按实际顺序生成，并能反查源位置。试听、导出和字幕使用同一编辑版本。撤销通过版本完成。独立序列可复用素材与对齐数据。

## 当前版本边界

新导入的 SRT 和波形工程共用 SQLite 渲染版本。主轨路由、波形删减和按文稿范围删减都进入同一个版本和撤销历史。旧的 IndexedDB 剪辑历史仍沿用原路径；桌面撤销历史和快照保存在 SQLite。源文件信息用于检测素材或缓存是否失效，不等于内容指纹。[README 的近五小时实测](../README.md)统计导入后的本地语音预处理，不代表实时播放、剪辑或导出的保证。

同一容器的音轨共享素材起点和波纹编辑。探测结果保留各流 PTS、时间基准和轨名提供的角色提示。剪后试听与导出共用按磁盘偏移读取的源缓存，磁盘缓存可以从项目首页清理。符合寻址条件的源音轨可按需解码目标附近的块。桌面连续定位只保留最新请求，设备回调切换待播缓冲，工作线程复用 CPAL 输出流。见[源时钟与同步组基线](spec/2026-12-07-source-clock-spec.md)、[磁盘 PCM 与共享渲染](spec/2026-12-07-pcm-render-spec.md)和[连续实时试听](spec/2026-12-07-realtime-playback-spec.md)。

SQLite schema 2 将撤销历史逐条存入独立表，当前状态保留片段实例和当前版本。历史与工程变更共用一个事务。素材序列和跨素材主序列使用同一个时间映射与渲染计划。未组装主序列时沿用第一份素材的剪辑。独立文件对齐到同一同步组和视图扩展仍待实现。见[工程时间线](spec/2026-12-07-project-timeline-spec.md)和[桌面和 CLI 共用主序列](spec/2026-12-08-shared-main-sequence-spec.md)。

PCM 读写细节按用途维护：`audio/pcm_cache.rs` 协调读取和解码，`audio/pcm_cache/cache_files.rs` 管文件校验、清理与容量，`audio/pcm_cache/coverage.rs` 只读取已就绪的播放区间。波形上方的缓存线不反映转写完成度。参见[PCM 存储与就绪视图](spec/2026-12-15-pcm-storage-boundary-spec.md)。

设备播放逻辑在 `audio/playback.rs`，输出回调、设备时钟、过期请求和 PCM 供给测试在 `audio/playback/tests.rs`。组件存储仍按 `components.rs` 的签名安装入口、`components/batch.rs` 的下载批次以及 `components/profiles.rs` 的方案选择维护。

## CLI 命令分派

- `src-tauri/src/bin/podcastctl.rs` 统一解析参数、校验工程身份、记录活动和输出响应。无工程的 `mark types` 留在入口。大稿件的 `timeline document` 直接输出项目服务序列化的字节，避免再构造一份 JSON 对象。
- `bin/podcastctl/speech.rs` 处理语音状态、任务控制和复核命令；`bin/podcastctl/document.rs` 处理文稿、章节、段落、标记及简略回执。两个模块从入口借用当前工程和参数，调用项目服务，不自行管理事务。对照修复用的 `--input` 仍单独读取。
- 改动命令先跑 `cargo test --locked --manifest-path src-tauri/Cargo.toml --test cli_dispatch`，再按[命令兼容性规格](spec/2026-12-15-cli-dispatch-boundaries-spec.md)回归实际读写和重试。

## 本地 Agent 接口

- `agent/reading.rs` 基于成片文稿的单次投影生成本机阅读批次，独立于工程内的编辑进度。用摘要和段落指纹跨转写版本续读。原有文稿游标和工程写入校验不变。
- `agent/work.rs` 传递有时限的工作阶段，`agent/foreground.rs` 观察阶段和焦点请求、采样系统窗口状态。前端由 `platform/nativeProjects.ts` 接收事件，`features/projects/useCodexWork.ts` 复用全窗口交接提示。

- Agent 可以读取或导出完整源稿与序列稿，也可以按章节、时段、关键词和上下文定位。固定快照支持分页，不完整的处理范围明确报告。
- CLI 提供机器可读契约。外部入口与桌面共用[固定标记字典和筛选预设](mark-taxonomy.json)、来源和范围，也共用创建序列、插入、删除、拆分、移动、校正、试听、应用、撤销和导出能力。接口交换可引用的源区间或序列出现位置。
- 预览、应用和导出以明确版本为准。版本用于复现结果和检测编辑冲突。用户可直接编辑和导出任意可渲染的序列版本。Agent 代剪时按用户确认的意向执行，收到用户导出指示后调用同一导出接口。低可信切点、多个匹配、版本冲突或失效锚点返回结构化结果，状态更新通过事务完成。重复请求可安全重试。
- Agent 负责选材与编辑决定，软件负责定位、剪口验证、持久化和渲染。MCP 或其他入口以后可复用同一服务。默认处理在本地。
- [Codex 写入反馈](spec/2026-12-19-codex-write-feedback-spec.md)复用工程 CLI 活动，实际提交后才显示。桌面原生前台策略只读取短时本机脉冲和偏好，不依赖 WebView 定时器，也不会替 CLI 拉起关闭的应用。

## 长任务与验证

- 原音按块处理，有界内存，已就绪片段可先读、先剪。任务进度和可复用产物持久化，恢复后跳过仍有效的窗口。
- 编辑审阅视图依赖同一版变更记录，提供删除痕迹、移位起点与落点、带原因的黄色风险标记及原版和剪后试听引用。
- 用户在界面和 Agent 通过 CLI 可以交替接手同一序列。验证需覆盖两种入口的输出一致、多个序列间的独立性、导出字幕与音频同步。
- 字级位置用于定位。可剪边界由最短气口设置、局部语音和波形证据判断。文稿位置可直接定位播放，未提交的手动试剪由临时序列驱动试听。章节粗剪可使用已验证的段落边界，不用等待区间内部所有字都达到精修条件。

[MVP spec](spec/2026-12-06-transcript-editing-mvp-spec.md) 定义接口能力、端到端任务和验收指标。
- 同一工程的桌面与 CLI 共享单槽波形生成，固定线程预算和流式取峰值。播放及预取独立于波形槽。主序列的音频版本变化时，编辑器按新旧时间线映射当前位置，再请求切换播放；仅文字变化不会触发这次切换。见[并行编辑和试听](spec/2026-12-07-concurrent-edit-playback-spec.md)。

## 长音频转写

- `speech/worker.rs` 承载独立的 VAD、ASR、对齐和标点进程协议。检测器报告相对语音区间，不改变源文件。识别器在可用的上下文里推理，按 `ownedStartMs` 到 `ownedEndMs` 交付本段文字。
- `speech/segmentation.rs` 只决定区间与候选停顿的取舍。`project/speech_jobs/planning.rs` 按当前焦点读取局部 PCM，检测和推理均在 SQLite 写事务之外。一次事务将待规划范围拆成已定界任务及左右余量，重开、快照和失败重试复用相同边界。
- `project/speech_jobs.rs` 保留队列数据结构、表结构与共享音频输入。命令从 `queue.rs` 入队或更改状态，从 `status.rs` 读取任务进度与复核详情。
- `project/speech_jobs/runtime.rs` 持有工程级调度锁，检查播放优先级和任务代次后领取任务；`stage.rs` 取音、推理、组织结果并按原条件回退。后台对齐可返回草稿，不直接写稿。
- `project/speech_jobs/writeback.rs` 在写事务内重查任务、素材和当前稿件，保留撤销和版本规则；成功提交后才通知界面。回归入口见[语音任务模块规格](spec/2026-12-15-speech-job-coordinator-spec.md)。
- `agent/desktop_delivery.rs` 通过运行实例持有的文件锁和一次性目录传递交接请求。开发版和正式版分别监听同渠道请求，共用 `desktop/project_commands.rs` 的待处理队列。前端在最近列表更新、编辑器路由提交后报告结果。前台激活由 `agent/foreground.rs` 独立控制，关闭前台开关不影响交接。
- 明确的转写交接（见[规格](spec/2026-12-19-speech-handoff-spec.md)）复用工程语音队列和桌面进程：`agent/speech_handoff.rs` 处理短寿命的本机打开请求，`project/background.rs` 提供同项目、可重新联系编辑窗口的后台作业租约。普通工程打开和单实例行为保持分离。 [从单录音准备项目](spec/2026-12-19-agent-audio-intake-spec.md)走同一受限载体的呈现模式：AppShell 复用最近列表、编辑器和 CLI 光晕，当前工程已忙则保持界面不切换。
- `project/speech_jobs/transcription.rs` 将识别结果转成原始时间轴上的候选词和情绪。相邻窗口的归属判断和对现有稿件的冲突检查是两件事：前者在组装候选时完成，后者留在事务里。
- `project/speech_jobs/alignment.rs` 挑选仍待对齐的句子，核对字序、相邻时间边界和整批结果。单句回退和整批校验共用同一套规则。两个结果模块均不读写工程或调用模型。参见[语音结果边界与回归用例](spec/2026-12-15-speech-result-boundaries-spec.md)。
- 每段独占一段源时间，上下文仅供推理。转写进度按独占时长累计，标点与对齐独立调度。配置与兼容规则见 [CLI](cli.md) 和 [动态分段规格](spec/2026-12-11-dynamic-asr-spec.md)。

Codex 集成由 `agent.rs` 按构建渠道解析 CLI 与 Skill 路径，`agent/integration.rs` 汇总版本和运行依赖检查。桌面和 CLI 共用该服务。开发工作区由 `scripts/dev.mjs` 在编译时启用，`build.rs` 从随包 Skill 生成开发入口。运行时环境变量不能切换正式版渠道。见[安装规格](spec/2026-12-10-agent-onboarding-spec.md)。

`agent/upgrade.rs` 在正式版首次进入首页时和 `agent sync` 共用升级判断。`agent/transaction.rs` 在安装锁内为受管文件维护回滚日志，安装、升级和显式恢复共用。打开状态卡与指南保持只读。

Codex 工作反馈由 agent/work.rs 独立观察当前渠道的最新工作事件，agent/commentary.rs 按用户选择增量解析关联本地轮次。仅在内存合并公开消息，经 codex-work 送达 useCodexWork。会话读取不占用前台激活和工程交接的轮询线程。详见 [工作反馈](spec/2026-12-20-codex-activity-spec.md)。

删除痕迹的恢复由 `timeline/move_trace.rs` 和 `timeline/move_trace/restore.rs` 共同处理。原边界不再相接时使用随剪辑映射的痕迹位置。恢复时先按被删片段的左右素材边界排出同一剪口的顺序，再只插入选中的片段。其他删除被分隔时，在其原音记录中保存可选的逐段位置 `positions`，后续插入、删除和调序与痕迹同步映射。详见[独立恢复删除痕迹](spec/2026-12-20-independent-delete-restore-spec.md)。

`project/text_delete.rs` 解析选中的对齐单元，`project/text_regions.rs` 依据原音实例、音轨和顺序形成连续区间。删除和恢复共用边界归属规则，物理片段拆分及批量引文分组不决定剪口。`project/delete_gaps.rs` 保留历史间隔检查的兼容接口，打开旧工程不会改写音频。正文和侧栏都用 `traces/traceEntries.ts` 按 Rust 返回的 `cutJoin.order` 生成一个可选文本区域。跨记录选区的试听与恢复共用 `project/restore_alignment.rs` 的字符映射和原音定位，只有两端需要局部对齐。见[连续文字删除](spec/2026-12-21-continuous-text-deletion-spec.md)。

`project/deleted_audio.rs` 读取有界原音波形，在序列副本上试听恢复效果。`project/restore_alignment.rs` 核对当前字幕与删除时保存的源帧边界。整处恢复、文字选区恢复和原音相对帧恢复在 `project/timeline_edits.rs` 解析后共用 `Sequence::restore_delete`。剪口计划仅处理单端微调。`project/cut_audio.rs` 把成片坐标与原音显示窗记录在版本化计划里，`timeline/move_trace/cut_audio.rs` 标注同一成片帧的接点并验证同源连续的外缘。剪口与时间线共享 `TimelineWaveform`，读已有局部 PCM 或定位解码对应原轨的短窗口；试听按钮才用共同的成片 WAV 渲染器读取拟定边缘连续保留的一侧，不跨剪口也不写入事务。见[文字选区与原音剪口](spec/2026-12-20-precise-cut-audio-spec.md)。

### Windows 原生语音入口

Rust 的 speech/worker.rs 继续通过 JSON Lines 启动独立推理进程。scripts/native-speech/sensevoice.h 共享 sherpa-onnx 配置、解码和时间分组。punctuation.h 共享 CT-Transformer 配置和标点预测。alignment.h 共享 ONNX Runtime 会话、张量推理和 fa-zh 字界计算。worker.mm 保留 macOS Foundation、诊断和语音活动检测入口，windows-worker.cpp 适配宽路径和 UTF-8 数据。build-windows-speech.ps1 以 MSVC 构建并将原生运行库和许可证放入 PodcastSpeech，安装版优先保留已有显式配置。没有自定义配置时，components/windows.rs 读取受管模型，复用 components.rs 的下载、暂存、互斥锁、原子指针和 components/payload.rs 的限长解压及摘要校验。ComponentManager 与 CLI 使用同一组件服务，setup-windows-asr.ps1 保留为旧版兼容入口。测试脚本的 Python 环境不进入应用。[Windows 配置说明](windows-speech.md)

### 工程回收边界

首页与 CLI 经 `project/deletion.rs` 共用目录归属、后台任务停机、占用检查和确认令牌。macOS 沿用 NSFileManager。Windows 的 `project/deletion/recycle.rs` 只接受本地固定盘的目标，复核卷和文件标识，关闭本次独占连接后再次检查。Shell 回调只接受回收操作，无法确认已回收时返回 PROJECT_TRASH。不会调用永久删除命令。

### 后台控制台进程

`background_command` 在 Windows 为媒体工具、语音进程、下载器和 CLI 版本检查统一设置 CREATE_NO_WINDOW。媒体命令由 `media/ffmpeg.rs` 枚举，`audio/pcm_cache.rs` 复用同一入口。各调用方继续管理管道、错误、取消和等待。用户主动打开的资源管理器及文本编辑器保留原启动方式。


### Windows 安装版与用户 CLI

`agent/windows_bundle.rs` 记录并核验安装目录、桌面程序、CLI 和原生语音依赖。用户 CLI 通过 `components/windows.rs` 复用安装版语音程序，通过 `agent/speech_handoff.rs` 冷启动桌面。已有实例沿用共享收件箱。媒体工具名由 `media/ffmpeg.rs` 统一提供。全量播放缓存沿用 `audio/pcm_cache/retained.rs` 的预留与补齐逻辑，Windows 通过 GetDiskFreeSpaceExW 检查目标卷的可用空间。

Windows 冷启动由 `agent/speech_handoff/windows_launch.rs` 负责，只向已校验的桌面程序传递请求文件，禁止继承调用方句柄。已有桌面进程继续使用共享收件箱。

### 语音检测与模型管理

`scripts/native-speech/vad.h` 封装双平台 Silero 输入和区间转换，`alignment.h` 复用 ONNX 会话。Windows 使用 `components/windows.rs` 的固定权重清单和安装锁，复用 `Transfer` 的语音检测下载与摘要校验、`profiles::Route` 的原生配置构造及共用分段器。只有内部原生路由能声明流水线能力，平台默认并行限制独立生效。组件管理页按后端返回的单项操作复用确认、下载和恢复交互。

### Windows 发布预检

Windows 工作流使用同一次 Cargo 构建生成独立的低版本 NSIS 验收包和当前候选包。只有候选包进入 windows-dist。scripts/windows-upgrade.ps1 校验安装登记和升级前后的数据摘要，scripts/windows-release.ps1 检查已安装文件、许可和发布者，scripts/release-windows.mjs 生成内测清单并复用 update-package.mjs 的签名验证。正式渠道前置条件和验收边界见 [Windows 发布准备](windows-release.md)。

## 网页剪辑

`remote/speech.rs` 按操作检查编辑权，复用 `desktop/speech_commands.rs` 的操作分发和 Store 队列。网页与桌面通过同一个 createSpeechSession 串行提交控制请求。源轨预听使用 remote/read.rs 和桌面媒体服务。remote/transfer.rs 为不支持文件选择器流式写入的浏览器提供一次性 WAV 下载，票据有效期 60 秒，停止共享后失效。

[临时外网共享](spec/2026-12-29-cloudflare-sharing-spec.md)由 `remote/tunnel.rs` 管理随机回环端口、启动探针及断线撤销。`remote/tunnel/process.rs` 在 macOS 用父进程控制管道、Windows 用 Job Object 管理官方连接器。`components/cloudflare.rs` 管理独立网络组件，校验固定版本和摘要，目录位于应用数据下的 network。`bin/podcastctl/remote.rs` 和桌面共用服务。公网转发只改变传输方式，授权、编辑及音频服务保持统一。

`src-tauri/src/remote.rs` 由桌面命令和 podcastctl remote serve 共用。每个邀请只接受一次配对。`remote/devices.rs` 负责同一监听器上的独立设备授权、状态与撤销，编辑租约按工程、设备和页面隔离。桌面和 CLI 复用 Server 管理设备，访问请求按工程身份访问 Store，浏览器无需 Tauri。构建时 `src-tauri/build.rs` 嵌入同一次 Vite 生成的首页与静态资源。先运行 `pnpm run build`，再构建桌面或 CLI。修改前端后需要重新构建宿主才能更新内嵌网页。

`src/main.tsx` 按宿主挂载 AppShell 或 RemoteSession。两者都使用 ProjectHome、SharedSourceEditor、SpeechProgress 和相同的编辑 Hook。桌面通过 nativeRemote 控制共享，网页通过 remoteSession 和 editorTransport 访问限定工程的 HTTP 接口。browserPlayback 只适配 Web Audio 输出。不要在 Rust 资源目录、网页入口或平台适配器中实现另一套编辑器或时间线规则。

[一键精剪](spec/2026-12-30-auto-edit-spec.md) 同样走 document suggestions。模型调用与静音判定在 `project/speech_jobs/quiet.rs`，候选定位在 `manuscript/fine_edit.rs`，自动选择和整批提交在 `project/suggestions.rs`。桌面与网页共享 FineEditView。单次扫描覆盖完整文稿，手动审阅按批操作。

### 导入处理计划

新建素材的选项见 `src/features/projects/import/ProcessingOptions.tsx`。桌面创建、远程上传和 CLI 在 `src-tauri/src/project/files.rs` 发布工程前写入计划。语音分批写回通过 `project/processing.rs` 推进本次计划的预期版本。持有 speech.lock 的队列在所有已排工作结束后才可回收自己的中断分析，精剪写入使用原时间线、版本、设备租约与快照。旧工程没有 import_plan 表，打开和手动语音命令沿用已有路径。参见 [处理规格](spec/2026-12-30-import-processing-spec.md)。

## 补处理和版本历史

`speech align`、桌面及网页的补对齐入口经 `project/speech_jobs/queue.rs` 排入原队列。首次快速转写后可手动补齐，不改写导入计划。直接精剪通过 `manuscript/score_cache.rs` 在项目中复用至多 8192 个模型窗口的概率，按模型版本及完整输入摘要匹配，不保存原文。缓存独立于快照和撤销。顺序剪辑的痕迹投影在 `timeline/move_trace/restore.rs` 查找同源片段间隙，其他情况复用单条恢复校验。

桌面 `project_snapshot` 和配对网页 `/snapshots` 共享 `desktop/snapshot_commands.rs` 操作，写入使用项目编辑租约。工程版本浮窗使用同一份快照列表和来源关系。详见[补处理、精剪复用与版本历史](spec/2026-12-30-processing-history-spec.md)。
