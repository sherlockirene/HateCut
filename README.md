# HateCut · 像改文字一样剪播客

[English](README.en.md) · [**下载 Windows / macOS 桌面版**](https://github.com/sherlockirene/HateCut/releases/latest) · [跟着示例剪一次](docs/first-edit.md)

**删掉中文访谈文稿里的一句话，音频里也会剪掉这句话，原录音不变。**

主持人问到一半，决定重新问一遍？把没说完的半句划掉，按播放就能听到改动：

> ~~那你第一次是怎么……我重新问。~~ 你当时听见了什么？

录音在电脑上转写，也可以用手机扫码，接着剪同一个项目。

![《街角的声音》里划掉的半句提问和下方的音频波形](docs/screenshots/readme-hero.png)

## 下载和安装

**找到和电脑型号对应的文件，手动安装只需要下载这一份。**

在[最新正式版](https://github.com/sherlockirene/HateCut/releases/latest)的 **Assets** 中选对应文件：

- **Windows x64：** 下载 `_x64-setup.exe`，双击安装。
- **Apple 芯片 Mac（M 系列）：** 下载 `-arm64.dmg`，打开后把 HateCut 拖进「应用程序」。
- **Intel Mac：** 下载 `-x64.dmg`，安装方式相同。

`.sig` 和 `podcast-update-*.zip` 是给自动更新用的，手动安装不用下载。

![下载页上的 Windows、Apple 芯片 Mac 和 Intel Mac 安装包](docs/screenshots/readme-install.png)

## 体验示例

**不用准备录音、安装模型或连接 Codex，就能听出剪前剪后的区别。**

在首页点「体验示例」，打开约五分钟的双人访谈《街角的声音》。从「版本」分别恢复「01 原始访谈」和「02 粗剪」，听两版开头：原本在结尾的一句话，现在成了开场白。再恢复「03 精剪」，打开「剪辑痕迹」看看哪些重复句被剪掉了。

每次打开示例都会创建新项目。[跟着示例剪一次](docs/first-edit.md)

![《街角的声音》示例的版本菜单：原始访谈、粗剪和精剪](docs/screenshots/readme-example.png)

## 本地转写

**把中文录音拖进来，电脑会在本机把它转成文字。**

在首页打开「模型与组件」，安装语音识别和字级对齐组件。导入录音后，若未自动开始，点「开始转写」。对齐完成后可以剪到单个汉字；需要自动补标点时，安装「智能标点」。[Windows 模型安装与排错](docs/windows-speech.md) · [历史转写性能测试](docs/speech-benchmark.md)

![语音处理面板显示 45 秒示例录音已完成转写、字级对齐和补标点](docs/screenshots/readme-transcribe.png)

## 按文字剪辑和恢复

**删多了可以只恢复几个字，换气或笑声没留全，还可以微调剪口。**

选中文字后点「删除」，也可以把一段回答移到前面。要找回原话，打开「剪辑痕迹」，选中要找回的几个字，再点「恢复所选文字和音频」。点「查看原音」先听被删的内容，或点删段两端的剪口标记，微调保留的音频。

![在删除痕迹中选中部分文字，准备恢复这几个字](docs/screenshots/readme-restore.png)

## 在手机或另一台电脑上剪

**电脑开着 HateCut，手机一扫码，就能在浏览器里接着剪同一个项目。**

1. 电脑保持开机、联网且不休眠。打开「网页访问」，选要共享的项目。只上传新录音时，可在首页不选项目。
2. 同一 Wi-Fi 下选「局域网」生成二维码；离开前也可选「外网 → 临时链接 → 开启外网访问」。首次需下载 Cloudflare 组件，可点「后台继续」。
3. 扫码后轻点文字试听，长按选中文字，拖动两端手柄调整范围，再点「删除」。手机上传的录音由电脑转写。
4. 用「添加设备」连接其他设备。同一项目可接管编辑权，多个项目可同时剪。用「停止共享」结束所有访问。

**邀请只发给可信的人。** 链接 5 分钟内有效且只能配对一次，共享最长 12 小时。已配对设备可编辑、导出共享项目和上传录音。局域网首次连接请核对电脑显示的证书指纹。外网临时链接是试用功能，音频和文稿经 Cloudflare 转发，连通性和上传大小受服务限制；也可以使用自己的 HTTPS 隧道。

<img src="docs/screenshots/readme-mobile.png" alt="手机浏览器预览里的文字选区、拖动手柄和剪辑按钮" width="420">

## 用 Codex 剪辑

**让 Codex 先剪一版，你回到 HateCut 听一听，哪里不满意再自己改。**

首页点「安装 Skill」或「连接 Codex」，打开已有文稿的项目，在 Codex 里选择 `podcast-edit`。比如这样说：

> 同一个故事讲了两遍，保留主持人有追问的那一遍。把最有意思的回答移到开场，留一份原版供我对比试听。

手动剪辑和本地转写无需使用 Codex。使用 Codex 剪辑时，相关文稿和操作结果会进入对话。[剪辑技能](skills/podcast-edit/SKILL.md) · [命令行参考](docs/cli.md)

![HateCut 窗口的操作光晕和底部完成提示](docs/screenshots/readme-codex.png)

## 导出成片

**剪满意了，把当前成片导出为 WAV，原始录音仍然保留。**

用「版本」保留不同剪法，试听确认后点「导出 WAV」。之后再改项目，不会改写已经导出的文件。

![编辑器右上角的导出 WAV 按钮和底部的导出完成提示](docs/screenshots/readme-export.png)

## 开发与反馈

[源码启动与贡献指南](CONTRIBUTING.md) · [反馈问题](CONTRIBUTING.md#反馈问题) · [私密报告安全问题](SECURITY.md)

## 源码许可

本项目仅对有权许可的自有代码采用 [GNU GPL 第 3 版](LICENSE)（`GPL-3.0-only`）。第三方代码、随附工具和模型权重适用各自的许可，详见[第三方组件说明](docs/third-party-components.md)。内置访谈的可授权素材另采用 CC BY 4.0，详见[素材许可与署名](src-tauri/resources/intro-demo/NOTICE.md#示例素材许可)。
