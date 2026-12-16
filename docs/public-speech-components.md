# Public speech components: qualification before publication

This is separate from the [public macOS app release](public-macos-release.md). A source checkout, the verification workflow and the output described here are **not** a public speech catalog. The app's release gate still requires the full signed catalog for both architectures and an actual clean first install with all models.

## What can already be checked

The manual [Public speech runtime acceptance workflow](../.github/workflows/public-speech-runtime.yml) obtains only the pinned official sherpa-onnx/ONNX Runtime SDK, ONNX Runtime header and Silero VAD from [the input lock](../scripts/native-speech/inputs.lock.json). It makes no authenticated model or component download. It verifies the SDK and alters only dylib IDs/load paths and ad-hoc signatures for the compiled native worker. Its fixed legal notices are kept with the partial candidate. After actual CPU inference on a fictional Mandarin fixture and a silence control, it repacks the same produced bytes twice and verifies identical gzip hashes; this is not a promise of identical compiled binaries across SDKs or runner images.

It then creates a throwaway RSA key in memory and compiles a local CLI that trusts **only** that fixture key. In an empty sandbox user directory, the CLI installs the actual runtime and VAD through a credential-free loopback endpoint. Incorrect signature, architecture and modified download must fail, without replacing the working installation. The missing ASR, alignment and punctuation payloads are intentionally **absent**; complete setup must fail. The signing key, fixture manifests and test outputs are not exposed as workflow artifacts. There are no GitHub Releases, app packages, production keys or server changes in this check.

Developers with pinned Node, Rust and FFmpeg can repeat it on the Mac matching the target CPU (choose new output directories outside the repo):

```sh
node scripts/native-speech/public-runtime.mjs /private/tmp/my-runtime-candidate
node scripts/native-speech/test/qualify-runtime-install.mjs /private/tmp/my-runtime-candidate /private/tmp/my-runtime-fixture-target
```

## Remaining inputs for a real release

| Stage | Evidence | Release status |
| --- | --- | --- |
| Runtime and VAD | Native runtime and fixed VAD verification above. Both upstream SDK versions and linked binary notices are pinned, not the historical installed binaries. | Eligible for qualification; not published. |
| Transcription | The [exact public sherpa-onnx archive](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) still reports the expected digest. The [publisher's model card](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) points to custom model terms. | Anonymous availability is not permission for the intended app use; do not mirror the weights or enable a default source yet. |
| Chinese alignment | Official HF revision `d770164` and [ModelScope v2.0.4](https://www.modelscope.cn/models/iic/speech_timestamp_prediction-v1-16k-offline) match byte-for-byte for the original Torch weight by published SHA-256 metadata. ModelScope’s pinned README (SHA-256 starting `3beaf34e000a`) lists Apache-2.0 but the pinned tree has no separate license file; the author’s pinned Hugging Face card points to the FunASR model agreement. That is conflicting channel evidence, not confirmation of which terms apply to redistributing the export. [Public verification](https://github.com/sherlockirene/HateCut/actions/runs/49717890382) converted that pinned input in a temporary runner and verified two Chinese snippets. It did not retain a download. | The [FunASR model license](https://github.com/modelscope/FunASR/blob/58830eca4012644aac0c3218c3ccc7d98f003fda/MODEL_LICENSE) covers derivatives and adds a reference/learning provision. Moving the export to another host does not settle normal app use. |
| Punctuation | The [exact public sherpa-onnx archive](https://github.com/k2-fsa/sherpa-onnx/releases/tag/punctuation-models) has the expected digest and documented variant; the exact weights used for the converted archive cannot yet be tied to a reviewed upstream revision. | Keep existing route disabled for public release until exact provenance/terms or a verified replacement is available. |

If existing-model terms cannot be resolved, the [official Whisper model weights](https://github.com/openai/whisper#license) are MIT and [Qwen3-ForcedAligner-0.6B revision c7cbfc2](https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B/tree/c7cbfc2048c462b0d63a45797104fc9db3ad62b7) is Apache-2.0 (the original alignment checkpoint is about 1.84 GB). [Qwen3-ASR-0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B/tree/5eb144179a02acc5e5ba31e748d22b0cf3e303b0) is also Apache-2.0. They are different runtimes/interfaces, not drop-in replacements for the current SenseVoice/CIF models. Switching would require a separate adapter, Chinese punctuation strategy, and correctness, disk and speed comparisons on Intel and Apple Silicon.

Only after the exact entire model set is qualified for the intended use: build the complete manifests, sign with a **separate** component key, set the architecture-specific model prerelease configuration, then run a fresh anonymous full pipeline. A released build must not silently use the runtime fixture, the Tauri updater key, or a private source.

## 公共 Release 与下一步

- [Intel 运行库](https://github.com/sherlockirene/HateCut/releases/tag/v0.1.0-components-x64)和 [Apple Silicon 运行库](https://github.com/sherlockirene/HateCut/releases/tag/v0.1.0-components-arm64)只有三项本机运行库与许可、SHA-256 等说明，没有模型权重、签名组件清单或应用安装包。
- [公共 fa-zh 参考下载](https://github.com/sherlockirene/HateCut/releases/tag/v0.1.0-components-common)适用于两种架构，带原模型名称、作者、固定原始来源与完整许可；这不是允诺商业或默认下发的普通使用许可。
- [完整参考首装验收](../.github/workflows/public-speech-reference-check.yml)使用这些真实公开地址，在独立用户目录以一次性 RSA 签署临时清单，再通过真实 CLI 完成安装和处理。SenseVoice/CT 标点由原厂固定归档提供，Silero 也取上游原件。这些验收清单、签名和权重不会上传。清单上写明参考用途，正式 App 的发行前检查即使看到有效签名，也不能接受它。
- 有完整正式使用许可后，采用独立的长期模型签名，仅签已审核的清单原始字节；发行前审核 Intel 和 Apple Silicon 两边的完整清单以及当前许可。单独的组件签名 Environment 不能替代对分发用途的批准，不能用应用的更新私钥签模型。
