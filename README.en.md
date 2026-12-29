# HateCut · Edit your podcast by text

HateCut turns Mandarin recordings into transcripts so you can cut and rearrange audio, mark quotes, build an outline and keep editing remotely on your phone or another computer.

[**Download for Windows or macOS**](https://github.com/sherlockirene/HateCut/releases/latest) · [Try the five-minute interview](#try-the-sample) · [简体中文](README.md)

![The sample interview in the editor, with a false start crossed out and the audio waveform below](docs/screenshots/readme-hero.png)

## Install HateCut

Find the installer for Windows x64, Apple silicon Mac or Intel Mac under **Assets** on the [download page](https://github.com/sherlockirene/HateCut/releases/latest).

| Your computer | Filename ends in | How to install |
| --- | --- | --- |
| Windows x64 | `_x64-setup.exe` | Double-click the installer |
| Apple silicon Mac (M series) | `-arm64.dmg` | Open it and drag HateCut to Applications |
| Intel Mac | `-x64.dmg` | Same as above |

Check your chip or processor under **Apple menu → About This Mac**. For a manual install, skip the `.sig` and update `.zip` files.

![Download page showing the Windows, Apple silicon and Intel installers](docs/screenshots/readme-install.png)

## Try the sample

Choose **体验示例** (Try the sample) on the home screen to open the sample interview. Switch between the original, rough cut and fine cut in **版本** (Versions) to hear the difference, or try editing it yourself. [Sample walkthrough in Chinese](docs/first-edit.md)

![The sample project’s version menu, with the original, rough and fine cuts](docs/screenshots/readme-example.png)

## Transcribe a recording

HateCut can transcribe Mandarin recordings, align each character to the audio and add punctuation on your computer, so you can click text to hear the matching audio.

1. On first use, open **模型与组件** (Models and components) and install the recommended speech components, including speech recognition and character alignment. For automatic punctuation, also install **智能标点** (Smart punctuation).
2. Choose **新建项目** (New project), drop in your recording and create the project. If transcription doesn’t start automatically, choose **开始转写** (Start transcription).

[Windows speech setup and troubleshooting](docs/windows-speech.md) · [Transcription benchmarks](docs/speech-benchmark.md)

![The speech panel showing completed transcription, character alignment and punctuation](docs/screenshots/readme-transcribe.png)

## Build an outline

Add chapters and subheadings so you can jump to the right passage from the outline in the sidebar.

Select text and use H1 for a chapter and H2 for a subsection. Use H3 if you need another level.

![The editor sidebar showing an H2 subsection nested under an H1 chapter](docs/screenshots/readme-outline-marks.png)

## Mark standout quotes

Mark lines you want to hear again so you can find them quickly in the sidebar.

Select text, choose **加标记** (Add mark) and save it as **金句** (Quote). Select an entry under **标记** (Marks) in the sidebar to jump back to the line.

![Transcript excerpts labeled as quotes in the editor sidebar](docs/screenshots/readme-marks.png)

## Cut and restore by text

Cut one line or several consecutive paragraphs from the transcript, move passages or restore deleted audio.

- **Cut and rearrange:** Select a line or drag across paragraphs, then choose **删除** (Delete) to cut the matching audio. Cut and paste text to move it.
- **Restore:** In **剪辑痕迹** (Edit traces), select what you want back and choose **恢复所选文字和音频** (Restore selected text and audio). Choose **查看原音** (View original audio) to listen first.

![A few words selected inside a deleted passage, ready to restore](docs/screenshots/readme-restore.png)

## Fine-tune a cut

Adjust where a cut starts or ends on a close-up of the waveform without reselecting the text.

Click the marker at either end of a deleted passage and drag the vertical line on the waveform. Use **试听保留侧** (Preview retained audio) to listen near the cut, then choose **应用剪口** (Apply cut).

![Waveform popup in the editor showing the cut position and audio preview button](docs/screenshots/readme-cut.png)

## Export a WAV file

Save different cuts, switch between them to compare, then export the current edit as a single WAV file.

Save or switch cuts in **版本** (Versions). When you’re ready, choose **导出 WAV** (Export WAV) in the top-right toolbar.

![Export WAV in the editor toolbar and a completion notice at the bottom](docs/screenshots/readme-export.png)

## Make a rough cut with Codex

Codex can read the transcript, build an outline, flag notable quotes and make a rough cut once you agree on what to keep and how long it should be; listen to and revise the result in HateCut.

On the home screen, choose **安装 Skill** (Install Skill). The button reads **连接 Codex** (Connect Codex) once installed. Open a transcribed project, then say in Codex:

> Use $podcast-edit to read this interview, outline it and pick out notable quotes. Let’s agree on what to keep and how long the episode should be before you make a rough cut.

You don’t need Codex to edit manually. If you use it, relevant transcript text and edit results enter the Codex conversation. [Editing skill](skills/podcast-edit/SKILL.md) · [CLI reference](docs/cli.md)

![HateCut’s activity glow and completion notice in the editor](docs/screenshots/readme-codex.png)

## Edit remotely on a phone or another computer

Listen to and edit the same project or upload new recordings from a browser on your phone or another computer, on the same Wi-Fi or over the internet.

Leave HateCut running on a connected, awake computer.

- **Same Wi-Fi:** In HateCut, open **网页访问** (Web access), choose the project and **局域网** (LAN), then scan the QR code. Tap text to listen; press and hold to select it, then choose **删除** (Delete). You can also upload recordings. Verify the certificate fingerprint against the one on your computer when you first connect.
- **Different networks:** Choose **外网 → 临时链接 → 开启外网访问** (Remote access → Temporary link → Enable remote access). The first use downloads a Cloudflare component. This experimental link relays audio and transcripts through Cloudflare, with service limits on connectivity and upload size. You can use your own HTTPS tunnel instead.

Only invite devices you trust: paired devices can edit and export shared projects and upload recordings. Invitations work once within five minutes; sharing lasts up to 12 hours. Choose **添加设备** (Add device) to pair another device or **停止共享** (Stop sharing) to end access.

<p align="center">
  <img src="docs/screenshots/readme-mobile.png" alt="Light mode in a phone browser, showing transcript selection handles and edit controls" width="48%">
  <img src="docs/screenshots/readme-mobile-dark.png" alt="Dark mode in a phone browser, showing deleted and moved passages with a compact waveform at the bottom" width="48%">
</p>

## Contribute

[Run from source and contribute](CONTRIBUTING.md) · [Report a problem](CONTRIBUTING.md#反馈问题) · [Report a security issue privately](SECURITY.md)

Project-owned code is licensed under [GPL-3.0-only](LICENSE). [Third-party code, tools and models](docs/third-party-components.md) retain their own licenses. The licensable demo material is available under CC BY 4.0; see the [demo credits and attribution](src-tauri/resources/intro-demo/NOTICE.md#示例素材许可).
