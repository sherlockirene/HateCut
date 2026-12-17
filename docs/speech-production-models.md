# HateCut 正式语音组件：来源与许可

这些由 HateCut 转换的 ONNX 文件与参考版组件分开。GitHub 的 `dependencies` 发布页是模型与依赖的下载目录，不是应用安装包。

| 模型 | 权重发布者与固定输入 |
| --- | --- |
| SenseVoiceSmall | 阿里巴巴集团（iic）[ModelScope 官方模型](https://modelscope.cn/models/iic/SenseVoiceSmall/summary)，文件修订 `70514a3da51f1160f51d18449dab6128bbd4928b`。HateCut 使用 [sherpa-onnx 导出程序](https://github.com/k2-fsa/sherpa-onnx/blob/142807252687d81b40d6315f23470a1512a00de3/scripts/sense-voice/export-onnx.py)，改为本地载入固定权重，再导出 INT8 ONNX。 |
| FunASR fa-zh | 阿里巴巴集团（iic）[ModelScope 官方时间戳模型](https://modelscope.cn/models/iic/speech_timestamp_prediction-v1-16k-offline/summary) `v2.0.4`。HateCut 将中文音频特征提取与模型一起导出，Intel 与 Apple 芯片共用这一份。 |
| CT-Transformer 中英标点 | 阿里巴巴集团（iic）[ModelScope 官方标点模型](https://modelscope.cn/models/iic/punc_ct-transformer_zh-cn-common-vocab272727-pytorch/summary) `v2.0.4`。HateCut 转为 INT8 ONNX，并加入 sherpa-onnx 所需的词表与标点元数据。 |

以上正式目录只使用发布者在固定 ModelScope 模型说明中按 Apache License 2.0 发布的输入。独立复建的产物随附完整 Apache 2.0 文本、来源修订、输入及输出 SHA-256、转换说明。来自其他发布渠道或原有参考目录的许可不因此改变。HateCut 的源码 GPLv3 不替代上述模型许可。

Silero VAD 按原 MIT 许可从固定的 faster-whisper 上游获取；ONNX Runtime（MIT）和 sherpa-onnx（Apache-2.0）的许可证及第三方通知仍在同一依赖发布页。VAD 和运行库不在这些模型归档中。

## 运行库目录

运行库是两种 macOS 架构各自匹配的 ONNX Runtime 与 sherpa-onnx 动态库。正式目录迁移只复用经过验证的相同字节，不重编译这些库、模型或 FFmpeg。中性前缀 `speech-runtime-0.1.0` 下提供每种架构的库、原始来源证明和独立许可文本；新组件清单 `speech-production-0.1.1` 由原组件密钥重新签名，保留组件内容版本与配套 SHA。它不包含旧的可下载语音程序，HateCut 自己的语音程序随应用发布。
