# HateCut · AI 播客剪辑工具

**爱播客，恨剪辑。** · [English](README.en.md)

HateCut 是一款面向中文播客和长篇访谈的 macOS 音频编辑器。录音在 Mac 上转成文字，删掉一句话，对应的音频就跟着剪掉。想把结尾的精彩片段挪到开场？移动那段文字，按播放键就能听到效果。原始录音始终保留。

[**下载 Mac 版**](https://github.com/sherlockirene/HateCut/releases/latest) · [体验示例](docs/first-edit.md) · [用 Codex 剪辑](#用-codex-剪辑) · [参与开发](CONTRIBUTING.md)

<!-- screenshots -->

## 第一次用，先听听剪辑前后的区别

在[下载页](https://github.com/sherlockirene/HateCut/releases/latest)的 **Assets** 里选一个安装包。M 系列 Mac 选 `arm64.dmg`，Intel Mac 选 `x64.dmg`。打开 DMG，把 HateCut 拖进「应用程序」。

1. 在首页点 **体验示例**，打开约五分钟的中文双人访谈《街角的声音》。无需准备录音、安装语音模型或连接 Codex。
2. 打开 **版本**，分别试听原始访谈和粗剪的开头。原本在结尾的「我给自己定过一条规则」，在粗剪里成了开场白。
3. 切回精剪，开启 **剪辑痕迹** 看哪些重复句被删掉了。你也可以自己改几句，满意后点 **导出 WAV**。

要剪自己的录音，在首页的 **模型与组件** 安装本地语音模型，再导入录音并转写。已有转写稿的项目可以直接开始剪辑。

## 用 Codex 剪辑

可以自己按文字剪，也可以让 Codex 先剪一版。比如，给它这样的要求：

> 把这期访谈粗剪到 40 分钟左右。同一个故事讲了两遍，保留主持人有追问的那一遍。

在首页点 **连接 Codex** 安装剪辑技能。打开有转写稿的项目，在 Codex 对话框输入 `@`，选择 **podcast-edit**，再说出你的要求。回到 HateCut 试听，调整剪口或恢复之前的版本。

本地转写在 Mac 上完成。使用 Codex 剪辑时，相关文稿和剪辑结果会进入 Codex 对话，无需上传原始录音。[了解剪辑技能](skills/podcast-edit/SKILL.md) · [命令行参考](docs/cli.md)

## 长录音转写要多久？

用同一段 **4 小时 58 分 54 秒**的无字幕录音实测，HateCut 0.1.24 在 Mac mini M4 上约用 **9 分 58 秒**，在 2019 款 MacBook Pro Intel i9 上约用 **17 分 29 秒**。这是本地语音处理时间，不含剪辑和导出。[查看测试条件、分项耗时与待核对片段](docs/speech-benchmark.md)

## 开发与反馈

目前支持 macOS（Apple 芯片和 Intel）。Windows、Linux、浏览器、iOS 和 Android 在后续计划中。

安装 Xcode 命令行工具后运行 `pnpm run dev`。没有 pnpm 时运行 `bash scripts/bootstrap.sh`。从源码运行时，打开示例、导入、试听和导出还需要 FFmpeg 和 ffprobe。

[贡献指南](CONTRIBUTING.md) · [反馈问题](CONTRIBUTING.md#反馈问题) · [私密报告安全问题](SECURITY.md)

## 源码许可

本项目仅对有权许可的自有代码采用 [GNU GPL 第 3 版](LICENSE)（`GPL-3.0-only`）。第三方代码、随附工具和模型权重适用各自的许可，详见[第三方组件说明](docs/third-party-components.md)。

内置访谈的可授权素材另采用 CC BY 4.0，详见[素材许可与署名](src-tauri/resources/intro-demo/NOTICE.md#示例素材许可)。
