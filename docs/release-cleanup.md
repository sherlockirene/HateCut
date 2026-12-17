# 正式版资源迁移与旧发布下架

这里只记录顺序和验收条件。发布或下架需由仓库所有者另行明确批准，不可从此文档自动执行。

## 1. 发布中性依赖，不改现有客户端

- 只在原仓库 [dependencies](https://github.com/sherlockirene/HateCut/releases/tag/dependencies)（ID `484474769`）增加新附件。受保护的组件签名流程从审核过的公开 `main` 使用控制 tag `v0.1.3-components-arm64`，一次审核两种架构，不创建新 Release。
- `speech-runtime-0.1.0-{arm64,x64}-*` 只复用两架构各两份已验字节的动态库。保留同版本厂商许可、来源证明与校验和，不发布旧语音程序。应用内 worker 还是随应用构建。
- 应用读取 `speech-production-0.1.1` 两种架构各两份重新签名的清单。组件内容版本仍是 `0.1.0`；现有四个正式模型／词表归档继续用原 URL，不复制、不重新转换。Silero VAD 保持固定的匿名上游来源。FFmpeg 10 个版本固定的构建附件完全不改。
- 审核新资产的 SHA、签名、权限和匿名访问；普通发布前置检查只走固定直链，不依赖 GitHub 公用 REST 查询额度。现有资产保持可用。

## 2. 发布并验证替代的正式应用

- 以数字 tag 发布 **v0.1.24**，沿用 `com.hatecut.desktop` 和正式更新签名；Intel 和 Apple Silicon 均需在干净 runner 中通过 Finder 启动、匿名模型首装和实际中文转写／对齐／标点。验证 [正式更新列表](https://api.github.com/repos/sherlockirene/HateCut/releases) 和两个 `podcast-update-0.1.24-{arm64,x64}.zip`。
- 通过 [正式安装验收](../.github/workflows/public-stable-installed.yml) 对同一用户目录验证 v0.1.23 → v0.1.24 两种架构的实际安装和重启，项目、安装好的标准模型及两份运行库保持原文件。若固定资源、签名、任一架构的安装或升级检查不通过，保留当前所有历史包和资源，不做第三步。
- 迁移锁 `scripts/native-speech/neutral-speech.lock.json` 的 `retireReleases` 记录九项旧 Release 的 ID、原 tag 提交、附件数量与附件元数据索引摘要；`retire` 记录依赖页拟下架附件的 ID、大小和 SHA-256。无需另建仓或重传模型。现有 v0.1.23 仍可在新版本完成验证前手动安装。

## 3. 再次确认后下架

- 保留正式 v0.1.24、单一 `dependencies` Release，保留 Git tags。可下架原 8 个旧 Release：`v0.1.20-reference`、`v0.1.21-reference`、`v0.1.22-reference`、`v0.1.1-components-arm64`、`v0.1.1-components-x64`、`v0.1.0-components-arm64`、`v0.1.0-components-x64`、`v0.1.0-components-common`。确认替代后才下架第 9 项 `v0.1.23`。删除的是 Release 而非 Git tag；旧安装包/更新/模型直链会失效。
- 依赖同页下架 `neutral-speech.lock.json` 中 `retire` 的精确 41 项：旧 `speech-reference-0.1.0-*` 32 项，以及旧签名清单和旧校验表 9 项；均按 ID 和摘要核对，不按通配符执行。保留 `retainProduction` 7 项、FFmpeg 10 项及新加的 21 项。稳定后应为 38 个依赖附件，无永久兼容副本。
- 独立测试仓 `sherlockirene/HateCut-release-check` 不服务正式安装或更新，可单独归档，保留历史 A/B 证据并可撤销。删除仓库是另一项决定，不随正式 Release 清理自动执行。
