# HateCut · Edit your podcast on the page

Sometimes the best opening comes in the last minute of an interview. HateCut turns your Mandarin recording into a transcript. Move that answer to the top, cross out the host’s “Hold on, let me ask that again,” and press play to hear your new cut.

[**Download for Windows or macOS**](https://github.com/sherlockirene/HateCut/releases/latest) · [Try the five-minute interview](#hear-what-a-different-opening-does) · [简体中文](README.md)

![The sample interview in the editor, with a false start crossed out and the audio waveform below](docs/screenshots/readme-hero.png)

## Install HateCut

Open the [download page](https://github.com/sherlockirene/HateCut/releases/latest). Under **Assets**, pick the installer for your computer:

| Your computer | Filename ends in | To install |
| --- | --- | --- |
| Windows x64 | `_x64-setup.exe` | Double-click the installer |
| Mac with Apple silicon (M series) | `-arm64.dmg` | Open it and drag HateCut to Applications |
| Mac with an Intel processor | `-x64.dmg` | Same as above |

Not sure which Mac you have? Open the Apple menu → **About This Mac** and look for **Chip** or **Processor**. Skip the signature and update files (`.sig` and `.zip`).

![Download page showing the Windows, Apple silicon and Intel installers](docs/screenshots/readme-install.png)

## Hear what a different opening does

Choose **体验示例** (Try the sample) on the home screen. You’ll get a five-minute Mandarin interview, *Sounds of the Street Corner*. No recording, speech models or Codex connection needed.

Open **版本** (Versions), restore **01 原始访谈** (Original), then try **02 粗剪** (Rough cut). The guest’s line “I set myself one rule” moves from near the end to the opening. Which version makes you want to keep listening? Restore **03 精剪** (Fine cut) and turn on **剪辑痕迹** (Edit traces) to find where the host started a question over. Opening the sample again creates a fresh project. [Sample walkthrough in Chinese](docs/first-edit.md)

![The sample project’s version menu, with the original, rough and fine cuts](docs/screenshots/readme-example.png)

## Turn your recording into an editable transcript

Mandarin transcription runs on your own computer. Once the transcript is ready, click a sentence to hear how it was said.

1. On first use, open **模型与组件** (Models and components) and install the recommended speech components. Speech recognition produces the text; character alignment lets you cut down to a single Chinese character. Install **智能标点** (Smart punctuation) if you want automatic punctuation.
2. Choose **新建项目** (New project), drop in your recording, then choose **创建项目…** (Create project) and a save location. If transcription doesn’t start automatically, choose **开始转写** (Start transcription).

[Windows speech setup and troubleshooting](docs/windows-speech.md) · [Transcription benchmarks](docs/speech-benchmark.md)

![The speech panel showing completed transcription, character alignment and punctuation](docs/screenshots/readme-transcribe.png)

## Cut the false start. Keep the laugh.

**Cut and rearrange on the page.** Select a repeated line and choose **删除** (Delete); playback skips it. To bring a story forward, cut the passage, place the cursor where you want it and paste. Play the transition to hear how the two passages sound together.

**Bring back only what you miss.** Open **剪辑痕迹** (Edit traces), highlight the words you want back in the crossed-out passage, then choose **恢复所选文字和音频** (Restore selected text and audio). Use **查看原音** (View original audio) to listen first. If the words are right but a laugh ends too abruptly, click the marker at that end of the cut and drag the line on the waveform.

![A few words selected inside a deleted passage, ready to restore](docs/screenshots/readme-restore.png)

## Export the cut you want to share

Listen through, then choose **导出 WAV** (Export WAV) at the top right. You get one audio file with the whole episode in the order you just heard. There’s no need to export each track separately.

Still deciding between two openings? Save each one under **版本** (Versions). Switch between them, listen, and export your pick.

![Export WAV in the editor toolbar and a completion notice at the bottom](docs/screenshots/readme-export.png)

## Ask Codex for a first cut

With hours of conversation to sort through, you can ask Codex to read the transcript, outline the episode and mark lines worth keeping. Agree on what stays and how long the cut should be, then listen to the edit yourself.

Use **连接 Codex** (Connect Codex) on the home screen to install the editing skill; the button reads **安装 Skill** if it isn’t installed. Open a transcribed project, then try this in Codex:

> Use $podcast-edit to read this interview. The guest tells the moving-house story twice; I’d like to keep the version where the host asks a follow-up. Suggest two openings. Let’s choose one and agree on a running time before you make a rough cut.

Codex is optional. If you use it, relevant transcript text and edit results are included in your Codex conversation. [Editing skill](skills/podcast-edit/SKILL.md) · [CLI reference](docs/cli.md)

![HateCut’s activity glow and completion notice in the editor](docs/screenshots/readme-codex.png)

## Pick up the same edit on your phone

You don’t need a mobile app. Leave HateCut running on a connected, awake computer, and open the project in a browser on your phone or another computer.

**On the same Wi-Fi:** On the computer, open **网页访问** (Web access), choose your project and **局域网** (LAN), and scan the QR code. Tap a sentence to listen. To cut, press and hold the text, drag the selection handles and choose **删除** (Delete). You can also upload a new recording from your phone for the computer to transcribe.

**Away from that Wi-Fi:** Before leaving, enable remote access under **外网 → 临时链接** (Remote access → Temporary link). The first use downloads a Cloudflare component. This experimental link relays audio and transcripts through Cloudflare; connectivity and upload sizes depend on the service. You can use your own HTTPS tunnel instead.

**Invite only devices you trust.** Paired devices can edit and export shared projects and upload recordings. An invitation can be used once within five minutes; sharing lasts up to 12 hours. On a LAN, check the certificate fingerprint against the one on your computer. Choose **添加设备** (Add device) to pair another device or **停止共享** (Stop sharing) to end access.

<img src="docs/screenshots/readme-mobile.png" alt="An interview open in the phone browser, with text selection handles and editing controls" width="420">

## Contribute

[Run from source and contribute](CONTRIBUTING.md) · [Report a problem](CONTRIBUTING.md#反馈问题) · [Report a security issue privately](SECURITY.md)

Project-owned code is licensed under [GPL-3.0-only](LICENSE). [Third-party code, tools and models](docs/third-party-components.md) retain their own licenses. The licensable demo material is available under CC BY 4.0; see the [demo credits and attribution](src-tauri/resources/intro-demo/NOTICE.md#示例素材许可).
