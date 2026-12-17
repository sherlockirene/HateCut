# HateCut · AI podcast editor for macOS

[简体中文](README.md) · **Love podcasts. Hate editing.**

Edit Mandarin podcasts and long interviews by editing the transcript. Delete a sentence to cut the matching audio, or move a story from the end to the opening. Press play to hear the result. Your original recording stays intact.

[**Download for Mac**](https://github.com/sherlockirene/HateCut/releases/latest) · [Try the demo](#hear-the-difference) · [Edit with Codex](#edit-with-codex) · [Contribute](CONTRIBUTING.md)

<!-- screenshots -->

## Hear the difference

Under **Assets** on the [latest release](https://github.com/sherlockirene/HateCut/releases/latest), choose the file ending in `arm64.dmg` for Apple silicon or `x64.dmg` for Intel. Open the disk image and drag HateCut into Applications.

1. Select **体验示例** on the home screen to open a five-minute fictional Mandarin interview. The demo works without your own audio, a speech model, or Codex.
2. Open **版本** and compare the original with the rough cut. A line about a personal rule moves from the end of the interview to the opening.
3. Restore the fine cut and turn on **剪辑痕迹** to see which repeated lines were removed. Make your own edits, then choose **导出 WAV** to save a copy.

For your own recordings, install a local speech model under **模型与组件** on the home screen, then import and transcribe your audio.

## Edit with Codex

Choose **连接 Codex** to install the editing skill. Open a project with a transcript, type `@` in Codex, select **podcast-edit**, and describe the cut you want.

> Make a 40-minute rough cut. The guest tells the same story twice. Keep the version where the host asks a follow-up question.

Listen back in HateCut and adjust the cuts. Transcription runs locally on your Mac. The [editing skill](skills/podcast-edit/SKILL.md) sends transcript text and editing results from the [CLI](docs/cli.md) to your Codex conversation. It does not require uploading the original audio.

## Local speech processing

HateCut 0.1.24 processed the same 4 h 58 min 54 s recording in about **9 min 58 s** on an M4 Mac mini and **17 min 29 s** on a 2019 Intel Core i9 MacBook Pro. These times exclude editing and export. [Benchmark details in Chinese](docs/speech-benchmark.md)

## Development and licensing

HateCut currently runs on macOS. Install Xcode Command Line Tools and run `pnpm run dev`, or use `bash scripts/bootstrap.sh` without pnpm. Development builds require FFmpeg and ffprobe for the demo, import, playback, and export.

[Contributing](CONTRIBUTING.md) · [Report a problem](CONTRIBUTING.md#反馈问题) · [Security](SECURITY.md)

Original project code is licensed under [GPL-3.0-only](LICENSE). [Third-party components and models](docs/third-party-components.md) retain their own licenses. See the [demo credits](src-tauri/resources/intro-demo/NOTICE.md) for the CC BY 4.0 material and attribution.
