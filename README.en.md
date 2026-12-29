# HateCut · Edit a podcast by editing its transcript

[简体中文](README.md) · [**Download for Windows or macOS**](https://github.com/sherlockirene/HateCut/releases/latest) · [Try the sample interview](#try-the-sample)

**Delete a sentence from a Mandarin transcript to cut the matching audio without changing the original recording.**

![A crossed-out question fragment in the sample interview with the audio waveform below](docs/screenshots/readme-hero.png)

The screenshots use the built-in interview, *Sounds from the Street Corner*. Did the host stop halfway through a question and start over? Delete the false start and press play to hear the cut:

> ~~So the first time, how did you… Let me start over.~~ What did you hear?

Transcription runs on your computer. You can also scan a QR code with your phone to keep editing the same project.

## Install HateCut

**Download one installer that matches your computer.**

![Windows, Apple silicon Mac and Intel Mac installers on the download page](docs/screenshots/readme-install.png)

Open **Assets** on the [latest release](https://github.com/sherlockirene/HateCut/releases/latest):

- **Windows x64:** Download the file ending in `_x64-setup.exe` and run it.
- **Apple silicon Mac (M series):** Download `-arm64.dmg`, open it and drag HateCut into Applications.
- **Intel Mac:** Download `-x64.dmg` and install it the same way.

The updater uses the `.sig` and `podcast-update-*.zip` files. You can skip them for a manual install.

## Try the sample

**Hear the difference between the original and the edit without recording anything, installing speech models or connecting Codex.**

![The sample interview’s version menu: original interview, rough cut and fine cut](docs/screenshots/readme-example.png)

Choose **体验示例** on the home screen to open a five-minute Mandarin interview. Use **版本** (Versions) to restore **01 原始访谈** (Original interview) and **02 粗剪** (Rough cut) and play their openings. A line from near the end now opens the interview. Then restore **03 精剪** (Fine cut) and turn on **剪辑痕迹** (Edit traces) to see the removed repetitions.

Each time you open the sample, HateCut creates a fresh project. [Sample walkthrough in Chinese](docs/first-edit.md)

## Transcribe on your computer

**Drop in a Mandarin recording and HateCut turns it into text on your computer.**

![The speech processing panel shows that transcription, character alignment and punctuation are complete for a 45-second sample](docs/screenshots/readme-transcribe.png)

For your first recording, install the speech components under **模型与组件** (Models and components), then import your audio and start transcription. Once alignment is complete, you can cut down to individual Chinese characters. Install the punctuation component to add punctuation automatically. [Windows speech setup in Chinese](docs/windows-speech.md) · [Historical speech benchmarks](docs/speech-benchmark.md)

## Cut and restore by text

**Restore just a few words if you cut too much, or fine-tune the cut to keep a breath or laugh.**

![Part of a deleted passage selected for restoration](docs/screenshots/readme-restore.png)

This Storybook preview uses the full built-in interview. The selected excerpt’s character timings and the waveform come from the original recording.

Select text to cut it, or move an answer to the beginning to try a different opening. Open **剪辑痕迹** (Edit traces) to listen to the deleted audio, then select just the words you want back. Click either boundary to adjust the cut. You can also listen to individual tracks and mark highlights.

## Edit on a phone or another computer

**With HateCut running on your computer, scan a QR code to keep editing the same project in your phone’s browser.**

<img src="docs/screenshots/readme-mobile.png" alt="Text selection, drag handles and edit controls in the mobile browser preview" width="420">

This browser preview uses the app’s mobile editor and the sample interview, without pairing to a desktop project.

1. Open **网页访问** (Web access) on the desktop and select the project to share. For a new upload, you can leave the project list empty on the home screen. Keep the computer on, connected and awake.
2. On the same Wi-Fi, choose **局域网** (LAN) and generate a QR code. For access away from home, choose **外网 → 临时链接 → 开启外网访问** (Remote access → Temporary link → Enable remote access) before leaving. The first run downloads Cloudflare’s connector. Choose **后台继续** to continue in the background, then reopen **网页访问** to check progress.
3. Scan the code. Tap text to listen, or press and hold to select it and drag the handles. The desktop app transcribes recordings uploaded from your phone.
4. Choose **添加设备** (Add device) for each additional device. Edit different projects at the same time or take over editing on the same project. Disconnect devices individually or choose **停止共享** (Stop sharing) to end all access.

**Share invitations only with people you trust.** Each link works once within five minutes. Sharing lasts up to 12 hours. Paired devices can edit and export shared projects and upload recordings. On a LAN, verify the certificate fingerprint against the desktop. The temporary remote link is experimental: Cloudflare relays audio and transcripts, and connectivity and upload sizes are subject to its limits. You can also use your own HTTPS tunnel.

## Edit with Codex

**Ask Codex for a first cut, then listen in HateCut and change anything you’d do differently.**

![HateCut shows a border glow and a completion notice after a local editing command](docs/screenshots/readme-codex.png)

The screenshot shows HateCut’s feedback after a local command organized the sample transcript. It is not a screenshot of a Codex conversation.

Choose **安装 Skill** (Install Skill) or **连接 Codex** (Connect Codex) on the home screen, open a transcribed project and select `podcast-edit` in Codex. For example:

> The guest tells the same story twice. Keep the version where the host asks a follow-up. Move the most interesting answer to the opening and keep the original version for comparison.

Local transcription and manual editing don’t need Codex. If you use Codex to edit, relevant transcript text and editing results enter the conversation. [Editing skill](skills/podcast-edit/SKILL.md) · [CLI reference](docs/cli.md)

## Export the finished edit

**Export your current edit as a WAV file without changing the original recording.**

![The Export WAV button in the top right and an export completion notice at the bottom](docs/screenshots/readme-export.png)

Save different edits using **版本** (Versions). Once you’re happy with what you hear, choose **导出 WAV** (Export WAV). Later edits won’t change files you’ve already exported.

## Development and licensing

[Contributing](CONTRIBUTING.md) · [Report a problem](CONTRIBUTING.md#反馈问题) · [Security](SECURITY.md)

Original project code is licensed under [GPL-3.0-only](LICENSE). [Third-party components and models](docs/third-party-components.md) retain their own licenses. See the [demo credits](src-tauri/resources/intro-demo/NOTICE.md) for the CC BY 4.0 material and attribution.
