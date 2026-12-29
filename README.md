# HateCut · 像改文字一样剪播客

[English](README.en.md) · [**下载 Windows / macOS 桌面版**](https://github.com/sherlockirene/HateCut/releases/latest) · [跟着示例剪一次](docs/first-edit.md)

**删掉中文访谈文稿里的一句话，音频里也会剪掉这句话，原录音不变。**

![《街角的声音》里划掉的半句提问和下方的音频波形](docs/screenshots/readme-hero.png)

主持人问到一半，决定重新问一遍？把没说完的半句划掉，按播放就能听到改动：

> ~~那你第一次是怎么……我重新问。~~ 你当时听见了什么？

录音在电脑上转写，也可以用手机扫码，接着剪同一个项目。

## 下载和安装

**找到和电脑型号对应的文件，手动安装只需要下载这一份。**

![下载页上的 Windows、Apple 芯片 Mac 和 Intel Mac 安装包](docs/screenshots/readme-install.png)

在[最新正式版](https://github.com/sherlockirene/HateCut/releases/latest)的 **Assets** 中选对应文件：

- **Windows x64：** 下载 `_x64-setup.exe`，双击安装。
- **Apple 芯片 Mac（M 系列）：** 下载 `-arm64.dmg`，打开后把 HateCut 拖进「应用程序」。
- **Intel Mac：** 下载 `-x64.dmg`，安装方式相同。

`.sig` 和 `podcast-update-*.zip` 是给自动更新用的，手动安装不用下载。

## 体验示例

**不用准备录音、安装模型或连接 Codex，就能听出剪前剪后的区别。**

![《街角的声音》示例的版本菜单：原始访谈、粗剪和精剪](docs/screenshots/readme-example.png)

在首页点「体验示例」，打开约五分钟的双人访谈《街角的声音》。从「版本」分别恢复「01 原始访谈」和「02 粗剪」，听两版开头：原本在结尾的一句话，现在成了开场白。再恢复「03 精剪」，打开「剪辑痕迹」看看哪些重复句被剪掉了。

每次打开示例都会创建新项目。[跟着示例剪一次](docs/first-edit.md)

## 本地转写

**把中文录音拖进来，电脑会在本机把它转成文字。**

![语音处理面板显示 45 秒示例录音已完成转写、字级对齐和补标点](docs/screenshots/readme-transcribe.png)

第一次剪自己的录音，先在首页「模型与组件」安装语音组件，再导入录音开始转写。字级对齐完成后可以剪到单个汉字；装好智能标点后，还可以自动补标点。[Windows 模型安装与排错](docs/windows-speech.md) · [历史转写性能测试](docs/speech-benchmark.md)

## 按文字剪辑和恢复

**删多了可以只恢复几个字，换气或笑声没留全，还可以微调剪口。**

![在删除痕迹中选中部分文字，准备恢复这几个字](docs/screenshots/readme-restore.png)

图为 Storybook 中使用演示文稿的实际恢复界面，展示只恢复所选文字的操作。

选中文字就能删除，想换开场也可以把一段回答移到前面。打开「剪辑痕迹」可试听被删的原话，划选其中一部分只恢复所选内容。点两端的剪口，可以微调保留的音频。多轨录音可以逐轨试听，重要段落可以加标记。

## 在手机或另一台电脑上剪

**电脑开着 HateCut，手机一扫码，就能在浏览器里接着剪同一个项目。**

<img src="docs/screenshots/readme-mobile.png" alt="手机浏览器里的文字选区、拖动手柄和剪辑按钮" width="420">

1. 在电脑上打开「网页访问」，选要共享的项目。只想从手机上传新录音，可以在首页不选项目。电脑需要保持开机、联网且不休眠。
2. 在同一 Wi-Fi 下选「局域网」生成二维码；出门前也可选「外网 → 临时链接 → 开启外网访问」。首次会下载 Cloudflare 组件，可以点「后台继续」，稍后回到「网页访问」看进度。
3. 扫码后，轻点文字试听，长按选择文字，再拖动手柄调整范围。从手机上传的新录音由电脑转写。
4. 点「添加设备」可接入更多设备。不同项目可同时剪，同一项目可接管编辑权。可以单独断开设备，也可以「停止共享」。

**邀请只发给可信的人。** 链接 5 分钟内有效且只能配对一次，共享最长 12 小时。已配对设备可编辑、导出共享项目和上传录音。局域网首次连接请核对电脑显示的证书指纹。外网临时链接是试用功能，音频和文稿经 Cloudflare 转发，连通性和上传大小受服务限制；也可以使用自己的 HTTPS 隧道。

## 用 Codex 剪辑

**让 Codex 先剪一版，你回到 HateCut 听一听，哪里不满意再自己改。**

![运行本地剪辑命令后，HateCut 窗口四周亮起光晕，底部显示操作完成](docs/screenshots/readme-codex.png)

图中用本地命令整理了示例文稿，展示的是 HateCut 的操作反馈，不是 Codex 对话截图。

首页点「安装 Skill」或「连接 Codex」，打开已有文稿的项目，在 Codex 里选择 `podcast-edit`。比如这样说：

> 同一个故事讲了两遍，保留主持人有追问的那一遍。把最有意思的回答移到开场，留一份原版供我对比试听。

手动剪辑和本地转写无需使用 Codex。使用 Codex 剪辑时，相关文稿和操作结果会进入对话。[剪辑技能](skills/podcast-edit/SKILL.md) · [命令行参考](docs/cli.md)

## 导出成片

**剪满意了，把当前成片导出为 WAV，原始录音仍然保留。**

![编辑器右上角的导出 WAV 按钮和底部的导出完成提示](docs/screenshots/readme-export.png)

用「版本」保留不同剪法，试听确认后点「导出 WAV」。之后再改项目，不会改写已经导出的文件。

## 开发与反馈

[源码启动与贡献指南](CONTRIBUTING.md) · [反馈问题](CONTRIBUTING.md#反馈问题) · [私密报告安全问题](SECURITY.md)

## 源码许可

本项目仅对有权许可的自有代码采用 [GNU GPL 第 3 版](LICENSE)（`GPL-3.0-only`）。第三方代码、随附工具和模型权重适用各自的许可，详见[第三方组件说明](docs/third-party-components.md)。内置访谈的可授权素材另采用 CC BY 4.0，详见[素材许可与署名](src-tauri/resources/intro-demo/NOTICE.md#示例素材许可)。
