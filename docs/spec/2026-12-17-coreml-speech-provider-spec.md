# Apple 芯片可选 Core ML 转写

## 范围

- Apple 芯片、macOS 15 或更新版本的新用户预选 Core ML，仅安装一个转写模型。已有 ONNX 转写的用户保留原有工作，直至主动安装和切换；明确选择的后端仍优先。Intel 和不兼容系统使用 ONNX。语音检测、字级对齐和标点使用共用组件；CLI 与桌面共用同一选择。
- Core ML 只改变同一转写请求的执行器。沿用 16 kHz 单声道、最多 28 秒、半开放剪口归属区间，返回与 ONNX 一样的 `items` 和 `annotations`。同一批任务不能悄悄混用另一后端。失败保留既有任务和文稿，用户可手动切回。
- 应用拥有的执行程序随应用更新。新增权重只从同仓库 `dependencies` 获取；组件签名、长度、SHA-256、平台与精确文件名全部核验后才启用。原有 URL、模型、更新签名与 Intel 构建不改。发布要求已可匿名下载，并通过实际安装、切换、转写、字级对齐和回切验收。

## 来源和发布条件

已在实验中测试的 FluidInference 转换不是正式分发输入。[固定模型说明](https://huggingface.co/FluidInference/sensevoice-small-coreml/tree/74bdbe74b2258f25b5400db72f6cbfbef7c74ded)将权重追溯至 Hugging Face 的 FunAudioLLM/SenseVoiceSmall，并沿用[上游模型协议](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)，其中有参考、学习用途条款。SDK 源代码许可证不能替代该模型的分发条款。

独立转换只接受 [ModelScope/iic/SenseVoiceSmall](https://modelscope.cn/models/iic/SenseVoiceSmall) 的固定 Apache-2.0 发布。原始权重、词表、CMVN 和模型说明使用既有 `production-models.lock.json` 中的精确 SHA-256；ANE 布局复用 [madeye 的 Apache-2.0 转换代码](https://github.com/madeye/sensevoice-mlx/tree/2f5f05bc3815a2228a8e6903672ba2be3588574e)，不使用其已编译模型或预提取查询权重。Core ML 特征/编码 I/O 要与实际已验证的短窗契约相同；新导出独立验收，不承接此前 FluidInference 的性能数据。

保持两端调用同一测试样本及帧划分。发布前至少检查：词表顺序精确相同；动态音频长度、输入形状档位和 padding 不吞词；越界的词归邻窗，不会重复；不返回 NaN；文字、情绪和时标会通过现有字级对齐；Apple 芯片真实运行速度有收益；默认及 Intel 路径不受影响。权属、签名、实测有一项不通过，不发布或启用新组件。

可变形状的编码器在实测中出现过短档乱码，即使运行成功也不合格。正式包采用 128、256、512 帧三个静态函数，共用 INT8 权重；根据真实帧数使用最小可用档，加载和运行异常不切换到未经核验的动态模型。

Intel 对照定位到标准编码末层的前馈卷积，12、28 秒样本的峰值超出 FP16 的有限范围。导出时在紧接归一化前等比例缩放该卷积输出和残差，同时调整归一化的 epsilon；只为这个归一化保留 FP32。修复前后同一源模型的 PyTorch FP32 输出逐值相等。修复后，Intel 的 Core ML 测试在 7、12、28 秒三档均与正式 ONNX 逐字一致；时标最大差 60 毫秒。这不代表 Neural Engine 已验证。

导出及诊断脚本位于 `scripts/native-speech/`，命名以 `coreml_` 开头；Swift worker 与固定来源、签名清单位于 `scripts/native-speech/coreml/`。

发布闸门：必须以精确候选文件在 Apple 芯片通过实测和正确性检查，才允许生成用于生产签名的组件目录或开启打包开关。


## 0.1.25 验收记录

验收时的签字记录保留当时的手动启用方案。0.1.25 在兼容机器第一次配置时预选 Core ML，但仍需用户点击安装才下载；已有后端的选择以及 Intel 的默认行为不变。

M4 使用同一份归档和三个公开合成窗口。暖机转写合计 425→71 毫秒（不含前后续处理），三档首次调用约 11、12、14 秒。未对实际硬件做单独 profiling。三档均完成、结果有限且重复一致，无自动切换回 ONNX；情绪结果一致，匹配段落的时间边界差不超过 60 毫秒。

相对 ONNX 的文字改动分别为 1/31、0/42、1/114（合计 2/187）。旧的逐窗 3% 检查在 31 字样本上不通过；保留原结果。为这次 **支持显式选择、不强行替换既有模型** 的正式发布，维护者明确接受短于 34 字窗口最多一处差异，其他窗口及全组合计仍不超过 3%。独立的 Intel 剧本校验中，ONNX 与 Core ML 分别错 5/158 和 6/158 字；后端差异不是相对剧本的错误率。模型签名、发布身份、字节校验、三档成功及 app 启用前的匿名下载验证不放宽。
