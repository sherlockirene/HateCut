# HateCut · AI podcast editor for macOS and Windows

[简体中文](README.md) · **Love podcasts. Hate editing.**

Edit Mandarin podcasts and long interviews by editing the transcript. Delete a sentence to cut the matching audio, or move a story from the end to the opening. Press play to hear the result. Your original recording stays intact.

[**Download HateCut**](https://github.com/sherlockirene/HateCut/releases/latest) · [Try the demo](#hear-the-difference) · [Edit with Codex](#edit-with-codex) · [Contribute](CONTRIBUTING.md)

<!-- screenshots -->

<p align="center">
  <a href="docs/screenshots/01-home.png"><img src="docs/screenshots/01-home.png" width="48%" alt="Models and Components on the home screen"></a>
  <a href="docs/screenshots/02-text-editor.png"><img src="docs/screenshots/02-text-editor.png" width="48%" alt="02 Text editor"></a>
</p>

<p align="center">
  <a href="docs/screenshots/03-edit-traces.png"><img src="docs/screenshots/03-edit-traces.png" width="48%" alt="03 Edit traces"></a>
  <a href="docs/screenshots/04-version-comparison.png"><img src="docs/screenshots/04-version-comparison.png" width="48%" alt="04 Version comparison"></a>
</p>

<p align="center">
  <a href="docs/screenshots/05-highlight-marks.png"><img src="docs/screenshots/05-highlight-marks.png" width="48%" alt="05 Highlight marks"></a>
  <a href="docs/screenshots/06-export-wav.png"><img src="docs/screenshots/06-export-wav.png" width="48%" alt="06 WAV export"></a>
</p>

## Hear the difference

Under **Assets** on the [latest release](https://github.com/sherlockirene/HateCut/releases/latest), choose the file ending in `arm64.dmg` for Apple silicon or `x64.dmg` for Intel. Open the disk image and drag HateCut into Applications. On Windows x64, choose the file ending in `_x64-setup.exe` on the same page. Older releases may only include Mac builds.

1. Select **体验示例** on the home screen to open a five-minute fictional Mandarin interview. The demo works without your own audio, a speech model, or Codex.
2. Open **版本** and compare the original with the rough cut. A line about a personal rule moves from the end of the interview to the opening.
3. Restore the fine cut and turn on **剪辑痕迹** to see which repeated lines were removed. Make your own edits, then choose **导出 WAV** to save a copy.

For your own recordings, install a local speech model under **模型与组件** on the home screen, then import and transcribe your audio.

Select an edit trace to see the deleted wording and the surrounding cut. To hear the uncut audio, switch to the original interview under **版本**.

<p align="center">
  <a href="docs/screenshots/08-trace-detail.png"><img src="docs/screenshots/08-trace-detail.png" width="100%" alt="Edit trace details with the deleted wording expanded"></a>
</p>
<p align="center"><sub>Built-in demo: the details for a deletion.</sub></p>

## Edit with Codex

Choose **安装 Skill** (Install Skill) the first time, or **连接 Codex** (Connect Codex) to check and update an installed skill. Open a project with a transcript, type `@` in Codex, select **podcast-edit**, and describe the cut you want.

> Make a 40-minute rough cut. The guest tells the same story twice. Keep the version where the host asks a follow-up question.

Listen back in HateCut and adjust the cuts. Transcription runs locally on your computer. The [editing skill](skills/podcast-edit/SKILL.md) sends transcript text and editing results from the [CLI](docs/cli.md) to your Codex conversation. It does not require uploading the original audio.

<p align="center">
  <a href="docs/screenshots/07-cli-activity.png"><img src="docs/screenshots/07-cli-activity.png" width="100%" alt="Editor edge glow and completion notification from a CLI operation"></a>
</p>
<p align="center"><sub>The edge glow and bottom notification show operation status. This screenshot uses a real CLI command to organize the demo; Codex uses the same indicator.</sub></p>

## Local speech processing

On an M4 Mac mini, the same **4 h 58 min 54 s** recording took **9:13.2 with ONNX CPU** and **4:53.9 with Core ML** from import through local speech processing. That saved **4 min 19 s**. Transcription alone fell from **4:52.4** to **1:05.7**, about **4.45×** as fast. These were two runs on the same Mac without controlling warm-up or run order. Editing and export were not timed.

Earlier ONNX results with 0.1.24: **9:58.0** on the M4 Mac mini and **17:28.6** on a 2019 Intel Core i9 MacBook Pro. [Benchmark details in Chinese](docs/speech-benchmark.md)

<p align="center">
  <a href="docs/screenshots/09-task-timings.png"><img src="docs/screenshots/09-task-timings.png" width="100%" alt="Speech task timings in the status bar"></a>
</p>
<p align="center"><sub>Open the task overview from the status bar. This screenshot measures a 45-second demo excerpt, not the long-recording benchmark above.</sub></p>

## Development and licensing

HateCut runs on macOS, with a Windows x64 installer in testing. Install Xcode Command Line Tools and run `pnpm run dev`, or use `bash scripts/bootstrap.sh` without pnpm. Development builds require FFmpeg and ffprobe for the demo, import, playback, and export.

[Contributing](CONTRIBUTING.md) · [Report a problem](CONTRIBUTING.md#反馈问题) · [Security](SECURITY.md)

Original project code is licensed under [GPL-3.0-only](LICENSE). [Third-party components and models](docs/third-party-components.md) retain their own licenses. See the [demo credits](src-tauri/resources/intro-demo/NOTICE.md) for the CC BY 4.0 material and attribution.
