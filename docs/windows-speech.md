# Windows x64 本地中文转写（G2 内测）

使用 SenseVoiceSmall INT8 和 sherpa-onnx CPU。首次准备从 GitHub 下载模型归档（约 155 MiB）并从 PyPI 安装运行依赖。转写在本机进行。请先确认适用的[模型说明](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)和使用条件。

1. 安装本次构建的 HateCut，退出程序。准备 64 位 Python 3.12 或 3.11，保留 Python 启动器。
2. 完整解压 Actions 下载包，在其中的 speech 文件夹打开 PowerShell。执行 `py -3.12 -X utf8 setup_windows_asr.py`。使用 3.11 时改为 `py -3.11`。无需管理员权限。
3. 看到“已启用本地转写”后重开应用，导入新的普通话录音。已排队的工程可重新打开后重试。先用短录音确认出稿，再处理长访谈。
4. 这是句级转写。部分文字恢复仍需字级对齐或手动选择原音。

默认运行环境在 `%LOCALAPPDATA%\HateCut\speech`，配置在 `%APPDATA%\podcast-desktop\speech.json`。若设置了 XDG_CONFIG_HOME，配置根目录优先使用它。脚本拒绝覆盖已有配置。需要隔离时指定 `--output C:\目录\asr.json`，再从设置了 PODCAST_SPEECH_CONFIG 指向该文件的终端启动应用。显式环境变量优先。

若归档校验失败，按提示移走损坏文件重试。配置或模型缺失时可继续剪波形或导入字幕。停用前退出应用，移走本脚本生成的配置文件，清除自己设置的覆盖变量，再按需删除对应的 sensevoice 子目录和归档。保留其他语音环境及用户工程。
