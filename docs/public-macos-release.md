# Windows 与 macOS 统一发布

正式版号标签指向已审核的 main。两个 macOS 架构和 Windows x64 并行打包，通过独立校验、签名与发布步骤，共用同一个 Release。

- **macOS 签名**仍为 ad-hoc，与原包一样；不等于 Developer ID 或 Apple 公证。应用内更新另外校验 Tauri 签名、架构及版本。
- **Tauri 更新信任**属于当前发布仓。为首个公开版本创建独立更新密钥；将公开半部设置为仓库变量 `HATECUT_UPDATER_PUBLIC_KEY`，只把新私半存到受保护的 `public-release-signing` Environment 的 `HATECUT_PUBLIC_UPDATER_PRIVATE_KEY`。限制 Environment 的部署引用为已审核的正式标签，并要求维护者审核；不要复用历史签名材料。更新地址由 GitHub 当前仓库身份产生。
- **模型签名和地址**独立。用单独的新 RSA 组件签名键；公开半部 PEM 以 base64 写入 `HATECUT_COMPONENT_PUBLIC_KEY_B64`（不是私钥）。`HATECUT_COMPONENT_TAG_ARM64` 和 `HATECUT_COMPONENT_TAG_X64` 指向当前公开仓的 `vX.Y.Z-components-arm64` / `vX.Y.Z-components-x64` **模型预发行**。可选 `HATECUT_COMPONENT_ALIGN_TAG` 让两架构共用 `vX.Y.Z-components-common` 下的同一对齐权重下载。公开应用无 GitHub 身份回退。
- 模型预发行必须先准备经过授权的完整文件和签名清单。只有确认分发和来源后才设置 `HATECUT_PUBLIC_COMPONENT_RELEASES_APPROVED=true`。构建前匿名检查两个清单、签名和所需文件；在两个真实 Mac runner 的干净用户目录中，打出的应用包内 CLI 必须下载、加载语音运行时并实测合成中文转写、对齐和补标点。缺任一组件、签名不正确或请求必须登录，整条发布线停止。
- 配齐前不要设置 `HATECUT_PUBLIC_RELEASE_ENABLED`。维护者审对版本说明、正式主分支、模型授权和安全环境后才能启用并推标签。失败的半成品留作草稿，不覆盖、删除或者冒充正式版；重跑不可绕过同一次产物、版本与 SHA 校验。Intel 和 Apple Silicon 都用同一个版本、同一个签名工位和一套规范，不再把手动分片拼装作为公开路径。

当前 fa-zh ONNX 的 GitHub 验证成功仅证明可以转换并运行；没有批准或上传一个完整的公开模型目录。本文件不是发布许可，也不保证常规下载已经可用。

## 正式发版遇到 GitHub 临时故障

[统一发布重试](../.github/workflows/release-retry.yml)在正式流水线结束后检查，并每 15 分钟定时检查一次。仅处理仍指向当前 main 的正式标签，要求发布门禁已通过、没有竞争发布、没有对应 Release。首次运行创建后 24 小时内不限制尝试次数，每次失败至少冷却 15 分钟。定时调度可能延迟。

- Windows 与 macOS 共用规则。只有 GitHub 明确报告未获得托管 runner，且任务没有 runner 和执行步骤时才重试。重跑复制的失败记录须能追溯到同一次运行、相同提交、任务名和结束时间的原始注释。
- 单个失败重排该任务及其下游。多个失败全部符合条件才请求一次重跑失败任务。复用已校验的同次运行产物。人工取消、测试超时、编译失败、签名或发布执行失败均停止重试。
- 监控只检出受保护的默认分支，不读取失败 run 的代码或环境；使用仓库自带的 `GITHUB_TOKEN`，不使用 PAT，且仅有 [Actions 写入](https://docs.github.com/en/rest/actions/workflow-runs#re-run-a-job-from-a-workflow-run)、[Checks 读取](https://docs.github.com/en/rest/checks/runs#list-check-run-annotations)和 Contents 读取权限。仍由原发布流水线重新校验产物、签名和发布。[GitHub 的重跑权限及引用规则](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)保留最初发起者和提交。

维护时用 `python3 -B -m unittest discover -s scripts -p test_ci_release_watchdog.py` 离线复核。用过往失败记录重现判定不等于已在新正式版本上演练整个自动重跑；监控不会为了测试而触发额外发布。

### 机器人重跑和跳过处理

正式标签的原始发起人必须是仓库所有者。重跑人允许所有者，以及从第二次起的 GitHub Actions 机器人。原始标签上的工作流不会因后续 main 修改而改变。

当机器人重跑结果为 skipped 时，监控核对本次所有上游任务、三端签名步骤及产物。仅当上次同一提交的 publish 明确未获得 runner 且本次仅它被跳过时，提交本次 publish 的任务 ID。若 GitHub 将矩阵和上游一起跳过，单独重跑 publish 也可能重新编译。此时监控明确报错并停止写入。不可使用旧 attempt 的 job ID。

### 正式发布的运行器分工

两个原生 macOS 构建任务各自只读挂载本机 DMG，检查 codesign、Info.plist、架构、内嵌更新公钥与组件来源，生成确定性归档。DMG 和更新归档在同一个不可变产物中，清单绑定版本、提交、架构和两份 SHA-256。Windows 使用原有安装和升级验收。

verify、sign、publish 使用独立 Ubuntu x64 运行器。verify 检查产物来源与摘要，输出待签文件的产物 ID 和内容摘要。sign 只检出签名脚本，下载一次锁定的 Linux Tauri CLI 包，每次解包前检查 SHA-512。只有签名步骤可读取 Environment 私钥，不执行应用。publish 无私钥，比较三端待签文件和构建产物，验证签名、重建更新 ZIP、验证草稿全部附件后公开。签名及其输入保留 7 天。发布任务单独重跑可以复用签名。

### 从已签名的运行恢复

适用于已包含恢复脚本的正式版本。在该标签的干净检出中，仓库所有者用 GitHub CLI 登录，准备 Node、Python 和 gh。先用 `python3 -B scripts/recover_release.py RUN_ID ATTEMPT` 只读验证原运行的提交、成功任务、产物、目录和更新签名。确认后追加 `--publish`，复用原签名，仅上传缺失附件。选取已完成签名的尝试编号，不能填已跳过的尝试。已有公开版本、同名冲突附件、说明变化或当前 main 已移动均会阻止发布。工具不读取签名密钥，不重签，不发起 Actions。

### 缓存和构建耗时

正式 Mac 矩阵必需两端通过，前端全量测试由 arm64 执行一次，原生回归、打包与应用验收仍覆盖两个架构。步骤摘要分别记录耗时。每次构建按锁文件安装依赖并编译，不读写 GitHub Actions 缓存。Windows 在同一运行中通过 windows-media 产物传递 FFmpeg，内测安装器验收失败后重新构建。正式发布继续复用同一运行、同一提交下已验证的构建和签名产物。分支推送和 PR 执行前端检查，正式标签由发布矩阵验收。

如需检查旧工作流遗留的标签缓存，本地执行 `node scripts/release-cache.mjs` 预览。需要清理时执行 `node scripts/release-cache.mjs --apply vX.Y.Z`，参数必须是当前最新正式版本。只按 ID 删除旧正式标签的编译缓存，排除运行中的标签和普通分支。不删除 Actions 产物或 Release 附件。

发布后可在对应标签目录运行 `HATECUT_RELEASE_CHANNEL=public HATECUT_UPDATER_PUBLIC_KEY="$(gh variable get HATECUT_UPDATER_PUBLIC_KEY)" python3 -B scripts/verify_public_updates.py`。gh 只读取仓库公钥，版本列表与三个平台的更新文件通过匿名 HTTPS 获取。脚本验证公开摘要、归档布局和 Tauri 签名，不安装软件。
