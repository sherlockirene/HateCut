# 公开仓 macOS 发布准备

这个流程沿用经核实的签名顺序，扩展到 Intel 和 Apple Silicon：数字版号标签对应已审核的 `main` → 双架构在 GitHub 打包、正常启动入口、不接触私钥 → 只读挂载并重建确定性更新归档 → 独立签名工位签已校验的字节 → 再挂载重建、复核签名 → 两架构资产及来源校验齐全后才把草稿转正式。旧的单架构与私人草稿工作流不再能在公开仓发布。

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
