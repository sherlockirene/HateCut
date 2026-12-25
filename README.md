# HateCut · AI 播客剪辑工具

**爱播客，恨剪辑。** · [English](README.en.md)

HateCut 是一款面向中文播客和长篇访谈的 桌面音频编辑器。录音在本机转成文字，删掉一句话，对应的音频就跟着剪掉。想把结尾的精彩片段挪到开场？移动那段文字，按播放键就能听到效果。原始录音始终保留。

[**下载桌面版**](https://github.com/sherlockirene/HateCut/releases/latest) · [体验示例](docs/first-edit.md) · [用 Codex 剪辑](#用-codex-剪辑) · [参与开发](CONTRIBUTING.md)

<!-- screenshots -->

<p align="center">
  <a href="docs/screenshots/01-home.png"><img src="docs/screenshots/01-home.png" width="48%" alt="首页的模型与组件"></a>
  <a href="docs/screenshots/02-text-editor.png"><img src="docs/screenshots/02-text-editor.png" width="48%" alt="02 文字剪辑主界面"></a>
</p>

<p align="center">
  <a href="docs/screenshots/03-edit-traces.png"><img src="docs/screenshots/03-edit-traces.png" width="48%" alt="03 剪辑痕迹"></a>
  <a href="docs/screenshots/04-version-comparison.png"><img src="docs/screenshots/04-version-comparison.png" width="48%" alt="04 版本对比"></a>
</p>

<p align="center">
  <a href="docs/screenshots/05-highlight-marks.png"><img src="docs/screenshots/05-highlight-marks.png" width="48%" alt="05 金句标记"></a>
  <a href="docs/screenshots/06-export-wav.png"><img src="docs/screenshots/06-export-wav.png" width="48%" alt="06 导出 WAV"></a>
</p>

## 第一次用，先听听剪辑前后的区别

在[下载页](https://github.com/sherlockirene/HateCut/releases/latest)的 **Assets** 里选一个安装包。M 系列 Mac 选 `arm64.dmg`，Intel Mac 选 `x64.dmg`。打开 DMG，把 HateCut 拖进「应用程序」。Windows x64 在同页选择以 `_x64-setup.exe` 结尾的安装器。若该版本仅列出 DMG，请参阅 [Windows 内测说明](docs/windows-speech.md)。

1. 在首页点 **体验示例**，打开约五分钟的中文双人访谈《街角的声音》。无需准备录音、安装语音模型或连接 Codex。
2. 打开 **版本**，分别试听原始访谈和粗剪的开头。原本在结尾的「我给自己定过一条规则」，在粗剪里成了开场白。
3. 切回精剪，开启 **剪辑痕迹** 看哪些重复句被删掉了。你也可以自己改几句，满意后点 **导出 WAV**。

要剪自己的录音，在首页的 **模型与组件** 安装本地语音模型，再导入录音并转写。已有转写稿的项目可以直接开始剪辑。

点击删除文字可以试听并恢复整段，划选其中的文字只恢复所选范围和内部停顿。点击两端剪口可以微调呼吸、笑声等声音的保留范围。

<p align="center">
  <a href="docs/screenshots/08-trace-detail.png"><img src="docs/screenshots/08-trace-detail.png" width="100%" alt="剪辑痕迹详情，展开了被删的原句"></a>
</p>
<p align="center"><sub>《街角的声音》示例 · 删除痕迹详情</sub></p>

## 用 Codex 剪辑

可以自己按文字剪，也可以让 Codex 先剪一版。比如，给它这样的要求：

> 把这期访谈粗剪到 40 分钟左右。同一个故事讲了两遍，保留主持人有追问的那一遍。

首次在首页点 **安装 Skill**；已安装时可从 **连接 Codex** 查看或更新技能。打开有转写稿的项目，在 Codex 对话框输入 `@`，选择 **podcast-edit**，再说出你的要求。回到 HateCut 试听，调整剪口或恢复之前的版本。

首页「更多」中，「显示 Codex 公开进度消息」默认开启，「跟随 Codex 阅读位置」默认关闭。前者会在本机读取本轮相关的 Codex 会话记录，显示公开进度和结束状态，消息不写入工程。没有适用记录时仍显示 CLI 操作提示。后者只在核对文稿位置后滚动，试听和手动浏览时暂停。切换开发版和发行版后，可在「连接 Codex」中选择「同步本版 CLI」。

转写在本机完成。使用 Codex 剪辑时，相关文稿和剪辑结果会进入 Codex 对话，无需上传原始录音。[了解剪辑技能](skills/podcast-edit/SKILL.md) · [命令行参考](docs/cli.md)

<p align="center">
  <a href="docs/screenshots/07-cli-activity.png"><img src="docs/screenshots/07-cli-activity.png" width="100%" alt="CLI 操作触发的边缘呼吸光和完成通知"></a>
</p>
<p align="center"><sub>处理状态会显示为窗口边缘的呼吸光和底部通知。图中用真实 CLI 命令整理示例章节，与 Codex 调用共享同一提示。</sub></p>

## 长录音转写要多久？

用同一段 **4 小时 58 分 54 秒**的无字幕录音实测，Mac mini M4 上全程本地语音处理由 **9:13.2（ONNX CPU）**缩短至 **4:53.9（Core ML）**，少用 **4 分 19 秒**；其中转写由 **4:52.4** 缩短至 **1:05.7**，速度约为原来的 **4.45 倍**。这些是同机两轮实际用时，未控制预热与运行顺序，不含剪辑和导出。

此前 0.1.24 的 ONNX 实测：Mac mini M4 **9:58.0**，2019 款 MacBook Pro Intel i9 **17:28.6**。[查看各阶段耗时和待核对片段](docs/speech-benchmark.md)

<p align="center">
  <a href="docs/screenshots/09-task-timings.png"><img src="docs/screenshots/09-task-timings.png" width="100%" alt="底部状态栏打开的语音任务耗时"></a>
</p>
<p align="center"><sub>从底部状态栏打开任务概览。图中用内置示例的 45 秒片段实拍，不是上面的长录音实测。</sub></p>

## 开发与反馈

目前支持 macOS（Apple 芯片和 Intel）。[Windows x64 安装版](docs/windows-speech.md)正在内测。Linux、浏览器、iOS 和 Android 在后续计划中。

安装 Xcode 命令行工具后运行 `pnpm run dev`。没有 pnpm 时运行 `bash scripts/bootstrap.sh`。从源码运行时，打开示例、导入、试听和导出还需要 FFmpeg 和 ffprobe。

[贡献指南](CONTRIBUTING.md) · [反馈问题](CONTRIBUTING.md#反馈问题) · [私密报告安全问题](SECURITY.md)

## 源码许可

本项目仅对有权许可的自有代码采用 [GNU GPL 第 3 版](LICENSE)（`GPL-3.0-only`）。第三方代码、随附工具和模型权重适用各自的许可，详见[第三方组件说明](docs/third-party-components.md)。

内置访谈的可授权素材另采用 CC BY 4.0，详见[素材许可与署名](src-tauri/resources/intro-demo/NOTICE.md#示例素材许可)。
