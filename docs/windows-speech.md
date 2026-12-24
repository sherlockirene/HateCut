# Windows x64 本地转写与字级对齐（G4 内测）

## 首次使用

1. 安装并打开 HateCut。在首页点击「模型与组件」，或导入普通话录音后点击「安装语音组件」。
2. 点击「下载并安装」。应用从 GitHub 下载约 298 MiB 的 SenseVoiceSmall、词表和 fa-zh，逐个校验，再用安装包里的原生 ONNX 程序加载。下载期间可关闭对话框，请保持应用运行。无需 Python、管理员权限或手动执行脚本。
3. 从工程内发起安装时，完成后会继续语音任务。等字级对齐完成后，尝试删除一句中的几个字，再选中删痕中的部分文字恢复。无法确认准确边界时仍可手动选择原音。

新模型只在点击安装后下载。推理在本机进行，音频不会随模型请求上传。参见 [SenseVoiceSmall 说明](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) 和 [FunASR 模型协议](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)。

## 管理与排错

- 中断后再次点击安装可尝试续传。请检查 GitHub 访问、系统 curl.exe 和磁盘空间，建议预留 1 GiB。
- 「校验并修复」复核文件摘要，重新下载缺损文件。两套模型都加载成功后才启用新版本。
- 「移除模型」需确认。保留录音、工程、文稿和用户自己的语音配置。模型使用中请先关闭相关工程再移除。
- 用过 G2 或 G3 配置脚本时，原配置仍优先生效。要改为应用管理，退出应用，备份并移走原 speech.json，再重开应用。默认文件位于 %APPDATA%\podcast-desktop\speech.json，设置 XDG_CONFIG_HOME 时优先用该目录。显式 PODCAST_SPEECH_CONFIG 优先于默认文件，需先取消该变量才能切换。
- 应用管理的模型按发行版存放在本机 LocalAppData 下的 components/windows-speech 目录。旧版手动配置的模型不会被自动清理。

点击「后台继续」后，可在首页或工程的「查看下载进度」回到同一任务。使用「暂停全部」保留已下载内容，点击「继续」恢复。转写与对齐共用一套安装，移除时会同时移除这两个模型。
