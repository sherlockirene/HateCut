# HateCut · Edit a podcast by editing its transcript

[简体中文](README.md) · [**Download for Windows or macOS**](https://github.com/sherlockirene/HateCut/releases/latest) · [Try the sample interview](#hear-the-difference)

HateCut transcribes Mandarin interviews on your computer. **Select a sentence and delete it to cut the matching audio.** Move an answer to the beginning to try a new opening. Your original recording stays intact.

Suppose your guest restarts an answer. Here’s what the cut looks like in the transcript, translated into English:

> ~~The first time I came here was… hang on, let me try again.~~ I first came here ten years ago.

Press play to hear the transition. If you cut too much, turn on edit traces (剪辑痕迹), listen to the deleted audio and restore just the words you want. Fine-tune the cut to keep a breath or a laugh.

![A deleted passage and its audio boundaries in the Chinese editor](docs/screenshots/08-trace-detail.png)

## Install HateCut

Open **Assets** on the [latest release](https://github.com/sherlockirene/HateCut/releases/latest) and download one file.

| Computer | Filename ending | Installation |
| --- | --- | --- |
| Windows x64 | `_x64-setup.exe` | Run the installer |
| Mac with Apple silicon (M series) | `-arm64.dmg` | Open the disk image and drag HateCut into Applications |
| Intel Mac | `-x64.dmg` | Same as above |

The updater uses the `.sig` and `podcast-update-*.zip` files. You can skip them for a manual install.

## Hear the difference

Choose **体验示例** on the home screen. The five-minute Mandarin interview comes with a transcript and three saved edits. You can try it without a recording, speech models or Codex.

1. Open **版本** (versions), restore **01 原始访谈** and play the opening.
2. Restore **02 粗剪** and listen again. A line about a personal rule that originally came near the end now opens the interview.
3. Restore **03 精剪** and turn on **剪辑痕迹** to see where the editor cut repeated phrases. Delete a sentence, undo it, then choose **导出 WAV** to save a copy.

Each time you open the demo, HateCut creates a fresh project. [Demo walkthrough in Chinese](docs/first-edit.md)

## Edit your own recording

1. **Transcribe.** Install the local speech components under **模型与组件** and import a recording. The desktop app transcribes and aligns the audio. Install the punctuation component to add punctuation automatically. [Windows setup and troubleshooting in Chinese](docs/windows-speech.md)
2. **Cut and listen.** Delete or reorder passages. After alignment, you can adjust cuts down to individual Chinese characters. Audition individual tracks and mark highlights.
3. **Export.** Save versions to compare edits, then export a WAV file. Later project edits leave previous exports untouched.

<details>
<summary>See the editor, version comparison, highlights and WAV export</summary>

<p>
  <img src="docs/screenshots/02-text-editor.png" width="48%" alt="Transcript editor">
  <img src="docs/screenshots/04-version-comparison.png" width="48%" alt="Version comparison">
  <img src="docs/screenshots/05-highlight-marks.png" width="48%" alt="Marked highlights">
  <img src="docs/screenshots/06-export-wav.png" width="48%" alt="WAV export">
</p>

</details>

## Edit on a phone or another computer

Use a browser to connect to the desktop app. **Keep the host computer awake, connected and running HateCut.** Your phone needs no separate app.

1. Open **网页访问** on the desktop and select projects to share. To start with a new upload, leave the project list empty on the home screen.
2. On the same Wi-Fi, choose **局域网** and generate a QR code. For remote access, choose **外网 → 临时链接 → 开启外网访问** before leaving. The first run downloads Cloudflare’s connector. Choose **后台继续** to continue in the background and reopen **网页访问** to check progress.
3. Scan the code. Tap text to listen, press and hold to select, then drag the handles. The desktop transcribes recordings uploaded from your phone.
4. Choose **添加设备** for each additional device. Edit different projects simultaneously or take over editing on the same project. Disconnect devices individually or choose **停止共享** to end all access.

**Share invitations only with people you trust.** Each link works once within five minutes. Sharing lasts up to 12 hours. Paired devices can edit and export shared projects and upload recordings. On a LAN, check the certificate fingerprint against the desktop before trusting the connection. The temporary tunnel is experimental. It routes audio and transcripts through Cloudflare and is subject to connectivity and upload limits. You can also configure your own HTTPS tunnel.

## Edit with Codex

For an optional first pass, choose **安装 Skill** or **连接 Codex** on the home screen. Open a transcribed project, select `podcast-edit` in Codex and try a request like this:

> The guest tells the same story twice. Keep the version where the host asks a follow-up. Move the most interesting answer to the opening and keep the original version for comparison.

Local transcription and manual editing work without Codex. When you use Codex, relevant transcript text and editing results enter the conversation. Return to HateCut to listen, adjust a cut or restore a version. [Editing skill](skills/podcast-edit/SKILL.md) · [CLI reference](docs/cli.md)

## Development and licensing

[Contributing](CONTRIBUTING.md) · [Historical speech benchmarks](docs/speech-benchmark.md) · [Report a problem](CONTRIBUTING.md#反馈问题) · [Security](SECURITY.md)

Original project code is licensed under [GPL-3.0-only](LICENSE). [Third-party components and models](docs/third-party-components.md) retain their own licenses. See the [demo credits](src-tauri/resources/intro-demo/NOTICE.md) for the CC BY 4.0 material and attribution.
