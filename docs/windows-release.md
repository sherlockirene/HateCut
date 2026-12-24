# Windows x64 发布准备

## 本轮产物

推送构建只生成未签名内测包。下载后在解压目录用 PowerShell 执行以下检查。摘要可核对传输一致性，发布者身份另行核验。

```powershell
$info = Get-Content -Raw windows-release.json | ConvertFrom-Json
if ($info.channel -ne 'unsigned-test' -or $info.automatic -or $info.arch -ne 'x64') { throw 'Unexpected channel' }
if ((Get-FileHash -LiteralPath $info.name -Algorithm SHA256).Hash -ne $info.sha256) { throw 'Installer changed' }
```

构建摘要包含候选包 SHA256。清单记录提交、版本、架构、模型来源及生产文件摘要。随包保留 FFmpeg 源码和构建脚本，安装后检查媒体、语音运行库和示例的声明文件。

## 自动化覆盖范围

- 复用当前二进制和资源生成 0.1.31 安装器夹具，只修改 NSIS 版本。隔离目录中创建项目、安装组件、连接 Agent、排队语音任务。核对升级与同版重装后的系统登记、工程文件、素材、偏好、用户 CLI 和活动模型摘要。同版本重装前模拟 ONNX 运行库丢失，要求安装器补回内容完全相同的 DLL。再验证桌面交接、真实转写和卸载。
- 模拟错误登记、无签名、无时间戳和错误发布者。用临时测试密钥验证跨平台包混用、错密钥、内容变更、非递增版本会失败。测试密钥不会进入应用。
- 旧版本夹具不包含历史程序行为。真实升级时仍需从过去已分发的安装包创建项目，验证旧数据库与配置迁移、重新连接 Agent、模型免下载及原工程试听。分别测试磁盘不足、文件占用、安装中断及用保留的上一份可信包恢复，确认用户数据未变。当前没有自动回滚承诺。

## 正式发布前

1. Windows 沿用 macOS 已确认的转写、对齐、标点模型分发结论。由 [dependencies](https://github.com/sherlockirene/HateCut/releases/tag/dependencies) 统一管理，windows-release.json 的 productionModels 记录生产文件和压缩包摘要。上游原始输入的 onHold 不用于判断生产模型的发布状态。
2. 在受控 Windows 签名环境为应用、CLI、原生助手及最终安装器完成代码签名和时间戳，核对第三方运行库来源。使用受信任的 Windows 更新签名密钥对最终 NSIS 文件签名，保留相邻的 .exe.sig。更新签名须包含完整文件名和版本。不要把私钥写入仓库或内测工作流。
3. Windows PowerShell 7 和 Node 24 下从已核对的发布提交执行预检。GITHUB_SHA 应为当前提交，PreviousVersion 来自已发布版本，发布者证书 SHA256 和 Tauri 格式更新公钥须从受信任配置独立提供。

```powershell
$env:GITHUB_SHA = git rev-parse HEAD
./scripts/verify-windows-release.ps1 -Installer $installer -PreviousVersion $previous -PublisherSha256 $certificateHash -PublicKey $trustedPublicKeyFile
```

4. 对最终签名候选包重新验收安装、升级、系统提示和失败恢复。预检本身不会发布、上传或打开自动更新。当前 Windows 仍禁用应用内更新。启用前须配置独立渠道和可信公钥，复用更新界面并单独验证 Windows 安装、失败恢复和版本选择。macOS 现有发布渠道和包名保持不变。
