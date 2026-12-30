# HateCut · 像改稿一样剪播客

HateCut 把中文录音转成文稿，让你直接删句、调顺序、标记金句、整理大纲，也能用手机或另一台电脑远程接着剪。

[**下载 Windows / macOS 版**](https://github.com/sherlockirene/HateCut/releases/latest) · [用五分钟访谈试剪](docs/first-edit.md) · [English](README.en.md)

![《街角的声音》的剪辑窗口：文稿里划掉了一句重问，下方是同一段访谈的波形](docs/screenshots/readme-hero.png)

## 下载和安装

HateCut 支持 Windows x64、Apple 芯片 Mac 和 Intel Mac，在[下载页](https://github.com/sherlockirene/HateCut/releases/latest)的 **Assets** 里选对应的安装包。

| 你的电脑 | 文件名结尾 | 安装方式 |
| --- | --- | --- |
| Windows x64 | `_x64-setup.exe` | 双击安装 |
| Apple 芯片 Mac（M 系列） | `-arm64.dmg` | 打开后把 HateCut 拖进「应用程序」 |
| Intel Mac | `-x64.dmg` | 同上 |

Mac 的芯片型号可以在「 → 关于本机」查看。手动安装不用下载 `.sig` 和更新用的 `.zip`。

![下载页上适用于 Windows、Apple 芯片 Mac 和 Intel Mac 的安装包](docs/screenshots/readme-install.png)

## 体验示例

在首页点「体验示例」，打开《街角的声音》。在「版本」里切换原版、粗剪和精剪，听听区别，也可以自己动手剪。[示例操作指南](docs/first-edit.md)

![《街角的声音》的版本菜单，可选择原始访谈、粗剪或精剪](docs/screenshots/readme-example.png)

## 转写自己的录音

HateCut 在本机转写中文录音，支持逐字对齐和自动补标点，点文稿就能试听对应的录音。

1. 首次使用，在首页打开「模型与组件」，安装推荐的语音组件，包括语音识别和字级对齐。想自动补标点，可再安装「智能标点」。
2. 点「新建项目」，拖入录音，选择导入后要做的处理。只想转写就关闭字级对齐和精剪，只想保存原片就关闭语音转写。
3. 需要按字剪辑时开启「字级对齐」。想先清理口癖、重复和长停顿，可以分别打开对应开关。首页和编辑器会显示处理进度。

[Windows 语音组件安装与排错](docs/windows-speech.md) · [转写速度实测](docs/speech-benchmark.md)

![语音处理面板：一段录音已完成转写、字级对齐和补标点](docs/screenshots/readme-transcribe.png)

## 自动精剪与恢复

打开工程里的「自动精剪」，选择清理内容和节奏，执行后直接试听。想保留某句话，可以从剪辑痕迹恢复。再次精剪会保护已手动恢复的自动剪口。多轨录音需要明确的混音主轨，剪口同步作用于各轨。

口癖辅助模型可在「模型与组件」中单独安装。没有安装时仍可使用规则识别。想让 Codex 先给建议，在「自动精剪 → 核对外部建议」中试听和决定是否采用。

打开「工程版本」可查看当前工作区从哪个版本派生。搜索名称或 `#编号` 定位版本，展开折叠节点查看中间步骤。恢复旧版本前，有未保存的修改会先生成恢复点。

## 整理大纲

给访谈加章节和小节标题，就能从侧栏的大纲直接跳到对应段落。

在文稿中选中文字，用 H1 添加章节、用 H2 添加小节；还需要细分时，可用 H3。

![编辑器侧栏的大纲，H1 章节下展开 H2 小节](docs/screenshots/readme-outline-marks.png)

## 标记金句

给值得回听的句子加上金句标记，就能在侧栏快速找回。

选中文字，点「加标记」，选「金句」后保存。在侧栏「标记」中点选条目可跳回原句。

![编辑器侧栏里带有「金句」标签的文稿条目](docs/screenshots/readme-marks.png)

## 按文字剪辑和恢复

在文稿里可以删一句或连续几段、调换段落顺序，也能恢复误删的内容。

- **剪辑和调序：** 选中一句或从一段拖选到另一段，点「删除」剪掉对应的声音；剪切后粘贴到新位置可以调整顺序。
- **恢复：** 在「剪辑痕迹」里选中文字，点「恢复所选文字和音频」，也可以先点「查看原音」试听。

![在已删除的一段话里选中几个字，准备单独恢复](docs/screenshots/readme-restore.png)

## 微调剪口

在局部波形里微调删段的起点或终点，不用重选文字。

点删段一端的剪口标记，拖动波形上的竖线。点「试听保留侧」听剪口附近保留的声音，确认后点「应用剪口」。

![编辑器中的剪口浮窗：局部波形、剪口位置和试听按钮](docs/screenshots/readme-cut.png)

## 导出 WAV

可以保存并切换不同剪法、试听比较，再把当前剪好的整期节目导出为一个 WAV 文件。

用「版本」保存或切换，选好后点右上角「导出 WAV」。

![剪辑窗口右上角的「导出 WAV」和底部的导出完成提示](docs/screenshots/readme-export.png)

## 用 Codex 做粗剪

Codex 可以通读文稿、整理大纲、标记金句，再按你确认的方向和时长做粗剪，剪完可回到 HateCut 试听和修改。

在首页点「安装 Skill」（已安装时显示「连接 Codex」），打开已转写的项目，然后在 Codex 里说：

> 用 $podcast-edit 通读这期访谈，整理大纲和金句，先跟我商量保留哪些内容、剪多长，再做粗剪。

手动剪辑不需要 Codex。使用 Codex 时，相关文稿和操作结果会进入对话。[剪辑技能说明](skills/podcast-edit/SKILL.md) · [CLI 参考](docs/cli.md)

![HateCut 窗口的操作光晕和完成提示](docs/screenshots/readme-codex.png)

## 用手机或另一台电脑远程剪辑

手机或另一台电脑可以在浏览器里试听、剪辑同一个项目，也能上传新录音；同一 Wi-Fi、外网都能连接。

运行 HateCut 的电脑需要保持联网且不休眠。

- **同一 Wi-Fi：** 在电脑上打开「网页访问」，选项目和「局域网」，用手机扫码。点文字试听，长按选中文字后点「删除」，也能上传新录音。首次连接请核对电脑显示的证书指纹。
- **不同 Wi-Fi：** 选「外网 → 临时链接 → 开启外网访问」。首次需下载 Cloudflare 组件。此功能仍在试用，音频和文稿经 Cloudflare 转发，连接和上传大小受服务限制；也可使用自己的 HTTPS 隧道。

配对设备可编辑、导出共享项目和上传录音，只向可信设备分享。邀请 5 分钟内可用一次，共享最长 12 小时。用「添加设备」连接下一台，用「停止共享」关闭访问。

<p align="center">
  <img src="docs/screenshots/readme-mobile.png" alt="手机浏览器的浅色界面，文稿选区两端有拖动手柄，下方有剪辑按钮" width="48%">
  <img src="docs/screenshots/readme-mobile-dark.png" alt="手机浏览器的深色界面，文稿显示删除和移位痕迹，底部是缩略波形" width="48%">
</p>

## 参与项目

[从源码运行和贡献](CONTRIBUTING.md) · [反馈问题](CONTRIBUTING.md#反馈问题) · [私下报告安全问题](SECURITY.md)

项目有权许可的自有代码采用 [GPL-3.0-only](LICENSE)。[第三方代码、工具和模型](docs/third-party-components.md)适用各自许可；内置访谈的可授权素材采用 CC BY 4.0，见[示例素材许可与署名](src-tauri/resources/intro-demo/NOTICE.md#示例素材许可)。
