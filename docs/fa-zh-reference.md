# FunASR fa-zh 字级对齐模型：参考与学习

本条 **模型预发行**不是 HateCut 安装包、应用更新或完整语音组件目录。它供参考与学习，未宣称覆盖生产、商业用途或其他不受限制的用途。HateCut 不会因这条发布自动安装这份模型或启用默认组件源。

- 原模型：**FunASR fa-zh**，作者 **Alibaba Group（阿里巴巴集团）**。
- 来源：[funasr/fa-zh 固定修订 d7701644d6e336f093501241beca010519c0986f](https://huggingface.co/funasr/fa-zh/tree/d7701644d6e336f093501241beca010519c0986f)。原始 `model.pt` 的 SHA-256 为 `f34ede558af831fb504206b25f1c2f27ca2f77753c26c4dd38d03323153b6f73`；这里不分发原始权重。
- 修改：HateCut 用仓库的 [ONNX 转换程序](https://github.com/sherlockirene/HateCut/blob/ad220b251f782fa38bbe38a5a83fb95a060008b3/scripts/native-speech/export.py) 将原始权重导出为 ONNX opset 17，将音频特征提取与 CIF 对齐所需输出纳入模型图。发布前在 ONNX Runtime CPU 上验证两段虚构普通话语音。解压后的文件为 `align.onnx`，适用于 Intel 和 Apple Silicon，无需分架构下载。
- 适用条款：[FunASR Model Open Source License Agreement 1.1（固定原文）](https://github.com/modelscope/FunASR/blob/58830eca4012644aac0c3218c3ccc7d98f003fda/MODEL_LICENSE)。完整中英协议随本条附件 `MODEL_LICENSE` 提供。使用、复制、修改或分享应保留作者、来源与模型名，并遵循协议。
- `SHA256SUMS.txt` 核对下载附件。解压后的 `align.onnx` 为 158,726,621 字节，SHA-256 为 `7d196f7d3be148b6a0add92754467d1e647d0fccd4c59e5e53e89beef97b2d00`。
