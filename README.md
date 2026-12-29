# HateCut · 像改稿一样剪播客

HateCut 把中文录音转成文字，让你直接在文稿上删句子、调顺序。

[**下载 Windows / macOS 版**](https://github.com/sherlockirene/HateCut/releases/latest) · [用五分钟访谈试剪](docs/first-edit.md) · [English](README.en.md)

![《街角的声音》的剪辑窗口：文稿里划掉了一句重问，下方是同一段访谈的波形](docs/screenshots/readme-hero.png)

## 下载和安装

打开[下载页](https://github.com/sherlockirene/HateCut/releases/latest)，在 **Assets** 里下载适合你电脑的安装包。

| 你的电脑 | 文件名结尾 | 安装方式 |
| --- | --- | --- |
| Windows x64 | `_x64-setup.exe` | 双击安装 |
| Apple 芯片 Mac（M 系列） | `-arm64.dmg` | 打开后把 HateCut 拖进「应用程序」 |
| Intel Mac | `-x64.dmg` | 同上 |

Mac 的芯片型号可以在「 → 关于本机」查看。手动安装不用下载 `.sig` 和更新用的 `.zip`。

![下载页上适用于 Windows、Apple 芯片 Mac 和 Intel Mac 的安装包](docs/screenshots/readme-install.png)

## 体验示例

在首页点「体验示例」，打开五分钟访谈《街角的声音》，直接试听和试剪，不用导入录音、安装模型或连接 Codex。

打开「版本」，分别恢复「01 原始访谈」「02 粗剪」「03 精剪」，听听同一期是怎么换开场、删重复的。打开「剪辑痕迹」就能看到哪里动过。[示例操作指南](docs/first-edit.md)

![《街角的声音》的版本菜单，可选择原始访谈、粗剪或精剪](docs/screenshots/readme-example.png)

## 转写自己的录音

导入中文录音，HateCut 会在本机生成文稿。点一句话就能试听对应的录音。

1. 首次使用，在首页打开「模型与组件」，安装推荐的语音组件，包括语音识别和字级对齐。想自动补标点，可再安装「智能标点」。
2. 点「新建项目」，拖入录音并创建项目。如果没有自动转写，就点「开始转写」。

[Windows 语音组件安装与排错](docs/windows-speech.md) · [转写速度实测](docs/speech-benchmark.md)

![语音处理面板：一段录音已完成转写、字级对齐和补标点](docs/screenshots/readme-transcribe.png)

## 按文字剪辑和恢复

选中文字点「删除」，就能剪掉对应的声音。要调整段落顺序，在文稿里剪切后粘贴到新位置。

要恢复，打开「剪辑痕迹」，在删掉的段落里选中文字，点「恢复所选文字和音频」。点「查看原音」可先试听；点段落边缘的剪口标记，可以拖动波形上的线，微调从哪儿剪。

![在已删除的一段话里选中几个字，准备单独恢复](docs/screenshots/readme-restore.png)

## 导出 WAV

点右上角「导出 WAV」，把当前剪好的整期节目保存为一个音频文件。用「版本」可以保留不同剪法，切换试听后再导出。

![剪辑窗口右上角的「导出 WAV」和底部的导出完成提示](docs/screenshots/readme-export.png)

## 用 Codex 做粗剪

让 Codex 根据文稿整理大纲、标记金句，也可以让它先粗剪一版，再回到 HateCut 试听和修改。

在首页点「安装 Skill」（已安装时显示「连接 Codex」），打开已转写的项目，然后在 Codex 里说：

> 用 $podcast-edit 通读这期访谈，整理大纲和金句，先跟我商量保留哪些内容、剪多长，再做粗剪。

手动剪辑不需要 Codex。使用 Codex 时，相关文稿和操作结果会进入对话。[剪辑技能说明](skills/podcast-edit/SKILL.md) · [CLI 参考](docs/cli.md)

![HateCut 窗口的操作光晕和完成提示](docs/screenshots/readme-codex.png)

## 在手机或另一台电脑上剪

手机或另一台电脑可以在浏览器里继续剪同一个项目。运行 HateCut 的电脑需要保持联网且不休眠。

- **同一 Wi-Fi：** 在电脑上打开「网页访问」，选项目和「局域网」，用手机扫码。点文字试听，长按选中文字后点「删除」，也能上传新录音。首次连接请核对电脑显示的证书指纹。
- **不同 Wi-Fi：** 选「外网 → 临时链接 → 开启外网访问」。首次需下载 Cloudflare 组件。此功能仍在试用，音频和文稿经 Cloudflare 转发，连接和上传大小受服务限制；也可使用自己的 HTTPS 隧道。

配对设备可编辑、导出共享项目和上传录音，只向可信设备分享。邀请 5 分钟内可用一次，共享最长 12 小时。用「添加设备」连接下一台，用「停止共享」关闭访问。

<img src="docs/screenshots/readme-mobile.png" alt="手机浏览器里的访谈文稿，选中的文字两端有拖动手柄，下方是剪辑按钮" width="420">

## 参与项目

[从源码运行和贡献](CONTRIBUTING.md) · [反馈问题](CONTRIBUTING.md#反馈问题) · [私下报告安全问题](SECURITY.md)

项目有权许可的自有代码采用 [GPL-3.0-only](LICENSE)。[第三方代码、工具和模型](docs/third-party-components.md)适用各自许可；内置访谈的可授权素材采用 CC BY 4.0，见[示例素材许可与署名](src-tauri/resources/intro-demo/NOTICE.md#示例素材许可)。
