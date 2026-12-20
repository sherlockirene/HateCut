# CLI 帮助与 Codex 剪辑技能

## 用户流程

桌面应用随包携带 podcastctl。用户主动点击「连接 Codex」后，将 CLI 安装到用户级稳定路径，将 podcast-edit 技能安装到 Codex 用户技能目录。复制工程提示只写本机剪贴板，内容包含技能名、CLI 绝对路径和当前工程路径。开发与正式包使用同一安装服务。编排模板和安装文件从仓库内唯一的技能目录嵌入。

## 接口

顶级帮助介绍项目、文稿、大纲与标记、剪辑确认和导出。二级帮助按命令组或操作获取参数、示例和错误。现有低层命令兼容，通过 help advanced 及 help all 发现。agent status、agent install 与 agent handoff 提供与桌面相同的连接和工程交接能力。Tauri 官方剪贴板插件负责原生复制。

## 验收

帮助不依赖打开工程。CLI 业务响应保留版本化 JSON。新用户目录里验证安装、幂等重装、用户文件冲突和从其他目录调用已安装 CLI。用短工程验证从读取原话、创建文稿结构和预览到应用剪辑，再按授权导出。Skill 与帮助的命令示例须能通过当前 CLI 执行。安装保留用户自行编辑的同名技能与入口，升级冲突要给出具体路径。

## 首页和剪辑页的 Codex 指南

两个工具栏在稳定位置提供同一个指南按钮。按钮和浮卡的底色均为中性材料；浮卡只有标题、阶段、示例、翻页和复制。阶段只是建议，可以浏览，不要求发送已打开工程的路径。编辑器按主序列实际引用的素材和音轨检查已保存的可读文字与转写进度；其他音轨、模型面板状态、字级对齐和补标点不阻塞。有真实大纲就推荐粗剪，无需先标金句。转写排队、运行、暂停、失败、取消与暂无文稿使用普通状态说明，没有复制按钮；仍能翻到其他示例并复制。首页的【音频路径】由用户替换；示例只委托建立工程，不承诺自动转写，打开已建工程后由现有桌面执行者接管。

当前界面为中文。对应英文文案：

- **New recording:** “Use $podcast-edit to create a HateCut project for my podcast recording at [audio path].”
- **Transcribing:** “HateCut is transcribing your audio. When it’s done, you can ask Codex to outline the episode.”
- **Transcript ready:** “Use $podcast-edit to read the full transcript, outline the episode, and mark the quotes worth keeping.”
- **Ready for a rough cut:** “Use $podcast-edit to make a rough cut from the outline. Cut repetition and tangents, but keep the standout quotes and the context they need.”

首页连接仍执行原安装和校验服务，成功后显示完整彩色就绪句。编辑器既有的工程交接、快照和导出不变。新增的示例复制只写系统剪贴板，不启动 Codex、不创建项目、不调度音频。验收覆盖深浅色、480px 工具栏、焦点、状态文案、翻页复制和原导出操作。

macOS 的内容浮窗回归：启动本地 Storybook 后运行 `swift scripts/test-content-popover-webkit.swift [端口]`，脚本用不显示窗口、非持久化的 WebKit 测量 480/960px 的深浅色、指南卡片尺寸，以及诊断、Agent 会话、版本、语音状态和模型浮窗的紧凑布局或长列表滚动。

## 首页 Skill 版本卡

首页确认未安装时显示「安装 Skill」，由用户单击安装，不先开版本卡；已安装保留「连接 Codex」打开版本卡。保留既有就绪反馈与旁边的圆形指南。沿用已经验收的单层浮卡与原生 popover，Storybook 使用同一组件。首次进入首页后台读取 Skill 状态，不联网、不创建目录、不登记旧文件，也不等待 CLI。每次打开卡片重新检查。Skill 独立版本的唯一来源是内置 SKILL.md 的 metadata.version；每次修改内置 Skill 内容都应提升它，不随应用版本自动提升。

区分未安装、已是本版、可更新、旧版未记录、本机修改和本机版本较新。已有的安装记录保留兼容；未记录版本不猜。检查全部发行内文件及记录中的已知旧文件摘要。新版本或用户文件不自动覆盖；更新和安装只由明确点击及最新状态校验触发。「打开 Skill 目录」在版本卡内常驻，只用系统打开固定安装根目录 `~/.agents/skills`，不进入 podcast-edit 子目录，不读取或枚举其他 Skill。目录存在且安全即可打开，目录不存在时禁用，不创建目录。轻量 CLI 仍可打开已经存在的目录，即使本产品 Skill 尚未安装；首页未安装态仅保留安装入口，不额外加按钮。

仅在已知版本且确有本机修改、当前版本不比内置版新时提供恢复。用户须在同一浮卡确认；检查内容指纹、受限目录和现有安装锁。在替换前将涉及的本机 Skill 文件保存在活动 Skill 目录之外，回传备份位置。发现状态变化或链接则停止，不降级、不删除无关文件、不修改系统 Codex 配置。恢复不会重装 CLI 或启动 Codex。验收用临时 HOME 覆盖状态、陈旧确认、路径、备份、已安装时打开目录和未安装时一键安装，以及深浅色、窄宽窗口、同卡确认及相邻指南。

旧安装记录没有版本号时，仍显示「未记录」。仅在已有入口且受管文件摘要全部与原安装记录一致、没有较新版本时，复用原生版本卡和现有安装按钮，明确点击「安装内置版」后用 ticket 同步 CLI 与 Skill。无记录、内容变更或路径不安全时不提供安装。验收覆盖旧安装迁移和过期确认。

开发版与正式版可能内置同版 Skill 却有不同的 CLI。Skill 文件和记录均为当前版时，版本卡复用现有安装按钮提供「同步本版 CLI」，显式点击才按最新 ticket 同步本版配套工具。保留本机修改保护，旧 ticket 仍拒绝。
