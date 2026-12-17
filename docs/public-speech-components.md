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

## 正式分发

[当前依赖发布](https://github.com/sherlockirene/HateCut/releases/tag/dependencies)不是应用安装包。稳定版只接受明确标注正式用途、按架构签名的清单。语音转写、对齐、标点的已验证来源见[模型出处与许可](speech-production-models.md)；Silero VAD 固定从上游获取，再核对签名清单里的 SHA-256。

中性运行库目录和新版签名清单不重新编译模型或第三方运行库。应用自己的语音程序随安装包；两份第三方库从同一依赖发布获取。按[正式迁移与收尾](release-cleanup.md)核对兼容性，先验收新版本，再下架旧地址。历史素材与已发布代码仍由旧 Git tag 提供溯源，不再作为日常发布入口。
