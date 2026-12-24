# Windows x64 本地转写与字级对齐（内测）

连接 Codex 后，用户级 CLI 与桌面共享已安装的语音组件。升级后从应用内重新连接，缺少运行库时先修复应用安装。详见 [CLI 参考](cli.md)。

Windows Baseline 的推送检查只运行功能验收。需要额外测量时，在 Run workflow 勾选 performance。

## 首次使用

1. 安装并打开 HateCut。在首页点击「模型与组件」，或导入普通话录音后点击「安装语音组件」。
2. 点击「下载并安装」。应用从 GitHub 下载约 358 MiB 的 SenseVoiceSmall、词表、fa-zh、Silero VAD v6 和 CT-Transformer，逐个校验，再用安装包里的原生 ONNX 程序加载。下载期间可关闭对话框，请保持应用运行。无需 Python、管理员权限或手动执行脚本。
3. 从工程内发起安装时，完成后会继续语音任务。等字级对齐完成后，尝试删除一句中的几个字，再选中删痕中的部分文字恢复。无法确认准确边界时仍可手动选择原音。

新模型只在点击安装后下载。推理在本机进行，音频不会随模型请求上传。参见 [SenseVoiceSmall 说明](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) 和 [FunASR 模型协议](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)。

## 管理与排错

- 中断后再次点击安装可尝试续传。请检查 GitHub 访问、系统 curl.exe 和磁盘空间，建议预留 1 GiB。
- 「校验并修复」复核文件摘要，重新下载缺损文件。整组更新时，所有模型都加载成功后才启用新版本。
- 「移除模型」需确认。保留录音、工程、文稿和用户自己的语音配置。模型使用中请先关闭相关工程再移除。
- 用过 G2 或 G3 配置脚本时，原配置仍优先生效。要改为应用管理，退出应用，备份并移走原 speech.json，再重开应用。默认文件位于 %APPDATA%\podcast-desktop\speech.json，设置 XDG_CONFIG_HOME 时优先用该目录。显式 PODCAST_SPEECH_CONFIG 优先于默认文件，需先取消该变量才能切换。
- 应用管理的模型按发行版存放在本机 LocalAppData 下的 components/windows-speech 目录。旧版手动配置的模型不会被自动清理。

点击「后台继续」后，可在首页或工程的「查看下载进度」回到同一任务。使用「暂停全部」保留已下载内容，点击「继续」恢复。转写与字级对齐可以分别安装、修复和移除。两项都安装好后即可转写。基础模型已就绪后，可在「语音检测」或「智能标点」行单独安装、校验和移除。顶部「校验并修复」会补齐所有模型，包括此前主动移除的可选项。顶部「移除模型」移除整组。

旧版无需重装。未安装语音检测时仍按音频能量寻找切分点，缺少智能标点时仍能转写和对齐。语音检测使用 [Silero VAD v6](https://github.com/snakers4/silero-vad) 的 [faster-whisper 1.2.1 ONNX 文件](https://github.com/SYSTRAN/faster-whisper/tree/v1.2.1/faster_whisper/assets)，授权文本位于安装目录 PodcastSpeech 中。

## 离线安装

在「模型与组件」的「高级选项 · 组件来源」选择本机目录，再在模型行点击安装，或使用顶部按钮安装整组。选择在本次应用运行期间生效，「恢复默认」切回在线下载。

| 模型 | 目录下的文件 |
| --- | --- |
| 转写 | `model.int8.onnx`、`tokens.txt` |
| 字级对齐 | `align.onnx` |
| 语音检测 | `vad.onnx` |
| 智能标点 | `punc.onnx` |

可以从同版本已安装模型复制所需文件到独立目录。请使用解压后的原始文件。应用按内置清单核对大小和 SHA256，通过原生加载自检后才启用。缺少文件或校验失败时保留已有安装，不从网络补齐。请勿选择正在使用的模型目录、共享盘、链接或在线占位文件。
