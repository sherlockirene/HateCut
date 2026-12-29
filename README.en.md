# HateCut · Edit a podcast by editing its transcript

[简体中文](README.md) · [**Download for Windows or macOS**](https://github.com/sherlockirene/HateCut/releases/latest) · [Try the sample interview](#try-the-sample)

**Delete a sentence from a Mandarin transcript to cut the matching audio without changing the original recording.**

Did the host stop halfway through a question and start over? Delete the false start and press play to hear the cut:

> ~~So the first time, how did you… Let me start over.~~ What did you hear?

Transcription runs on your computer. You can also scan a QR code with your phone to keep editing the same project.

![A crossed-out question fragment in the sample interview with the audio waveform below](docs/screenshots/readme-hero.png)

## Install HateCut

**Download one installer that matches your computer.**

Open **Assets** on the [latest release](https://github.com/sherlockirene/HateCut/releases/latest):

- **Windows x64:** Download the file ending in `_x64-setup.exe` and run it.
- **Apple silicon Mac (M series):** Download `-arm64.dmg`, open it and drag HateCut into Applications.
- **Intel Mac:** Download `-x64.dmg` and install it the same way.

The updater uses the `.sig` and `podcast-update-*.zip` files. You can skip them for a manual install.

![Windows, Apple silicon Mac and Intel Mac installers on the download page](docs/screenshots/readme-install.png)

## Try the sample

**Hear the difference between the original and the edit without recording anything, installing speech models or connecting Codex.**

Choose **体验示例** on the home screen to open a five-minute Mandarin interview. Use **版本** (Versions) to restore **01 原始访谈** (Original interview) and **02 粗剪** (Rough cut) and play their openings. A line from near the end now opens the interview. Then restore **03 精剪** (Fine cut) and turn on **剪辑痕迹** (Edit traces) to see the removed repetitions.

Each time you open the sample, HateCut creates a fresh project. [Sample walkthrough in Chinese](docs/first-edit.md)

![The sample interview’s version menu: original interview, rough cut and fine cut](docs/screenshots/readme-example.png)

## Transcribe on your computer

**Drop in a Mandarin recording and HateCut turns it into text on your computer.**

Open **模型与组件** (Models and components) and install speech recognition and character alignment. Import your recording. If transcription doesn’t start automatically, choose **开始转写** (Start transcription). Once alignment is complete, you can cut down to individual Chinese characters. Install **智能标点** (Smart punctuation) for automatic punctuation. [Windows speech setup in Chinese](docs/windows-speech.md) · [Historical speech benchmarks](docs/speech-benchmark.md)

![The speech processing panel shows that transcription, character alignment and punctuation are complete for a 45-second sample](docs/screenshots/readme-transcribe.png)

## Cut and restore by text

**Restore just a few words if you cut too much, or fine-tune the cut to keep a breath or laugh.**

Select text and choose **删除** (Delete), or move an answer earlier to try a different opening. To bring words back, open **剪辑痕迹** (Edit traces), select the words and choose **恢复所选文字和音频** (Restore selected text and audio). Choose **查看原音** (View original audio) to listen first, or click either cut marker to fine-tune the audio boundary.

![Part of a deleted passage selected for restoration](docs/screenshots/readme-restore.png)

## Edit on a phone or another computer

**With HateCut running on your computer, scan a QR code to keep editing the same project in your phone’s browser.**

1. Keep the computer on, connected and awake. Open **网页访问** (Web access) and select the project to share. Leave the list empty to upload a new recording.
2. On the same Wi-Fi, choose **局域网** (LAN) to generate a QR code. For access away from home, choose **外网 → 临时链接 → 开启外网访问** (Remote access → Temporary link → Enable remote access) before leaving. The first run downloads Cloudflare’s connector; choose **后台继续** (Continue in background) if needed.
3. Scan the code. Tap text to listen. To cut, press and hold to select text, drag the handles and choose **删除** (Delete). The desktop app transcribes recordings uploaded from your phone.
4. Choose **添加设备** (Add device) to connect more devices. Edit separate projects at once or take over editing on the same project. Choose **停止共享** (Stop sharing) to end all access.

**Share invitations only with people you trust.** Each link works once within five minutes. Sharing lasts up to 12 hours. Paired devices can edit and export shared projects and upload recordings. On a LAN, verify the certificate fingerprint against the desktop. The temporary remote link is experimental: Cloudflare relays audio and transcripts, and connectivity and upload sizes are subject to its limits. You can also use your own HTTPS tunnel.

<img src="docs/screenshots/readme-mobile.png" alt="Text selection, drag handles and edit controls in the mobile browser preview" width="420">

## Edit with Codex

**Ask Codex for a first cut, then listen in HateCut and change anything you’d do differently.**

Choose **安装 Skill** (Install Skill) or **连接 Codex** (Connect Codex) on the home screen, open a transcribed project and select `podcast-edit` in Codex. For example:

> The guest tells the same story twice. Keep the version where the host asks a follow-up. Move the most interesting answer to the opening and keep the original version for comparison.

Local transcription and manual editing don’t need Codex. If you use Codex to edit, relevant transcript text and editing results enter the conversation. [Editing skill](skills/podcast-edit/SKILL.md) · [CLI reference](docs/cli.md)

![HateCut’s activity glow and completion notice in the editor](docs/screenshots/readme-codex.png)

## Export the finished edit

**Export your current edit as a WAV file without changing the original recording.**

Save different edits using **版本** (Versions). Once you’re happy with what you hear, choose **导出 WAV** (Export WAV). Later edits won’t change files you’ve already exported.

![The Export WAV button in the top right and an export completion notice at the bottom](docs/screenshots/readme-export.png)

## Development and licensing

[Contributing](CONTRIBUTING.md) · [Report a problem](CONTRIBUTING.md#反馈问题) · [Security](SECURITY.md)

Original project code is licensed under [GPL-3.0-only](LICENSE). [Third-party components and models](docs/third-party-components.md) retain their own licenses. See the [demo credits](src-tauri/resources/intro-demo/NOTICE.md) for the CC BY 4.0 material and attribution.
