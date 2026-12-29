# HateCut · 像改文字一样剪播客

[English](README.en.md) · [**下载 Windows / macOS 桌面版**](https://github.com/sherlockirene/HateCut/releases/latest) · [跟着示例剪一次](docs/first-edit.md)

HateCut 把中文访谈录音转成文字。**选中一句话，按删除，录音里这句话也会被剪掉。** 把一段回答移到开头，就能听到重新编排的开场。原始录音始终保留。

比如，嘉宾说了两遍开场白。你可以在文稿里这样剪：

> ~~我第一次来这儿是……等一下，我重新说。~~ 我第一次来这儿是十年前。

点播放，直接听剪口是否自然。删多了？打开「剪辑痕迹」，试听被删的原话，只恢复想留下的几个字。需要保留笑声或换气时，还可以在剪口微调音频边界。

![文稿里的删除痕迹和剪口试听](docs/screenshots/08-trace-detail.png)

## 下载和安装

在[最新正式版的 Assets](https://github.com/sherlockirene/HateCut/releases/latest) 中，按电脑型号选一个安装包。

| 电脑 | 文件名结尾 | 安装方式 |
| --- | --- | --- |
| Windows x64 | `_x64-setup.exe` | 双击安装程序 |
| Mac，Apple 芯片（M 系列） | `-arm64.dmg` | 打开后将 HateCut 拖入「应用程序」 |
| Mac，Intel 处理器 | `-x64.dmg` | 同上 |

手动安装只需上表中的文件。`.sig` 和 `podcast-update-*.zip` 供自动更新使用。

## 第一次用，先听听剪辑前后的区别

**没有录音也可以试。** 首页点「体验示例」，打开约五分钟的双人访谈《街角的声音》。示例自带文稿和三个版本，无需安装模型或连接 Codex。

1. 打开「版本」，恢复「01 原始访谈」，试听开头。
2. 恢复「02 粗剪」，再听开头。原本在结尾的「我给自己定过一条规则」现在成了开场白。
3. 恢复「03 精剪」，打开「剪辑痕迹」查看删掉的重复句。试着再删一句、撤销，最后点「导出 WAV」另存音频。

每次打开示例都会新建一份项目。[查看示例步骤和素材说明](docs/first-edit.md)

## 剪自己的录音

1. **准备文稿。** 在首页「模型与组件」安装本地语音组件，导入录音。桌面端完成转写和字级对齐，安装智能标点后还可以自动补标点。[Windows 模型安装与排错](docs/windows-speech.md)
2. **剪辑和试听。** 选中文字删除或调序。字级对齐完成后可以精确剪到单字。多轨录音可以逐轨试听，重要段落可加标记。
3. **保存成品。** 用「版本」保留不同剪法，确认后导出 WAV。之后再改项目，不会改写已经导出的文件。

<details>
<summary>查看文字剪辑、版本对比、金句标记和导出界面</summary>

<p>
  <img src="docs/screenshots/02-text-editor.png" width="48%" alt="文字剪辑主界面">
  <img src="docs/screenshots/04-version-comparison.png" width="48%" alt="版本对比">
  <img src="docs/screenshots/05-highlight-marks.png" width="48%" alt="金句标记">
  <img src="docs/screenshots/06-export-wav.png" width="48%" alt="导出 WAV">
</p>

</details>

## 在手机或另一台电脑上剪

手机用浏览器打开桌面端共享的项目，无需安装 App。**运行 HateCut 的电脑需要保持开机、联网且不休眠。**

1. 在电脑上点「网页访问」，选择要共享的项目。只想从手机上传新录音时，可以在首页不选项目。
2. 同一 Wi-Fi 下选「局域网」并生成二维码。人在外面时，提前选「外网 → 临时链接 → 开启外网访问」。首次使用会下载 Cloudflare 组件，可以点「后台继续」，再从「网页访问」查看进度。
3. 手机扫码后，轻点文字试听，长按选字，拖动手柄调整范围。上传新录音后，由电脑负责转写。
4. 再连一台设备时点「添加设备」。不同项目可同时编辑，同一项目可接管编辑权。可单独断开设备，或点「停止共享」结束全部访问。

**只把邀请发给可信的人。** 每个链接仅可配对一次，5 分钟内有效，共享最长 12 小时。已配对设备可编辑、导出共享项目并上传录音。局域网首次连接请核对电脑显示的证书指纹。外网临时链接为试用功能，音频和文稿经 Cloudflare 转发，连通性和上传大小受服务限制。也可使用自定义 HTTPS 隧道。

## 用 Codex 剪辑

想让 Codex 先剪一版？在首页按提示选择「安装 Skill」或「连接 Codex」，打开有文稿的项目，在 Codex 里选择 `podcast-edit`，试着这样说：

> 同一个故事讲了两遍，保留主持人有追问的那一遍。把最有意思的回答移到开场，留一份原版供我对比试听。

手动剪辑和本地转写都无需 Codex。使用 Codex 时，相关文稿和操作结果会进入对话。回到 HateCut 可以试听、微调或恢复版本。[剪辑技能](skills/podcast-edit/SKILL.md) · [命令行参考](docs/cli.md)

## 开发与反馈

[源码启动与贡献指南](CONTRIBUTING.md) · [历史转写性能测试](docs/speech-benchmark.md) · [反馈问题](CONTRIBUTING.md#反馈问题) · [私密报告安全问题](SECURITY.md)

## 源码许可

本项目仅对有权许可的自有代码采用 [GNU GPL 第 3 版](LICENSE)（`GPL-3.0-only`）。第三方代码、随附工具和模型权重适用各自的许可，详见[第三方组件说明](docs/third-party-components.md)。内置访谈的可授权素材另采用 CC BY 4.0，详见[素材许可与署名](src-tauri/resources/intro-demo/NOTICE.md#示例素材许可)。
