# Windows x64 原生中文转写及字级对齐（G3 内测）

HateCut 安装包包含原生推理程序、sherpa-onnx 和 ONNX Runtime。无需 Python 或管理员权限。首次配置从 GitHub 上游下载约 155 MiB 的 SenseVoiceSmall INT8 和约 140 MiB 的 fa-zh ONNX 归档。脚本核验两份归档及解压后的对齐模型 SHA256。请先确认[模型说明](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)和 [FunASR 模型协议](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)及适用条件。后续推理在本机离线运行。

1. 安装本次构建，退出 HateCut。在安装目录打开 PodcastSpeech 文件夹，在该文件夹打开 PowerShell。
2. 运行 `powershell.exe -NoProfile -File .\setup-windows-asr.ps1`。脚本会先验证原生模型能否加载，再创建用户配置。
3. 出现 “Native CPU speech enabled” 后重开应用，导入一段普通话录音。已排队的工程可重开后重试。等待对齐完成，删掉连续几个字，再从删痕中间选字恢复。原有句级字幕可在剪辑时按需对齐。如果模型无法确认字界，仍需手动选择原音。

模型默认保存到 `%LOCALAPPDATA%\HateCut\speech`，配置默认写入 `%APPDATA%\podcast-desktop\speech.json`。XDG_CONFIG_HOME 存在时优先作为配置根目录。显式 PODCAST_SPEECH_CONFIG 优先于默认文件。

脚本拒绝覆盖已有配置。若从 G2 或 G2.1 的仅转写配置迁移，请先退出应用，备份并移走原配置，检查是否设置了上述覆盖变量，再运行脚本。换安装目录时也需要重新配置。要停用时移走新配置，按需清理对应模型和归档，用户工程保留。

归档校验失败时移走提示中的文件后重试。可以使用参数 `-Archive 'D:\模型\sensevoice.tar.bz2'` 指定已下载的原始归档。对齐归档可用 `-AlignArchive` 指定。追加 `-AsrOnly` 可仅配置转写，此时不提供自动字级对齐。参数 `-Output` 可指定独立的配置路径，需要自行将 PODCAST_SPEECH_CONFIG 指向它。
