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
2. 按[统一发布流程](release-channels.md)准备同一个版本号和更新说明。既有 macOS 签名任务同时为 Windows 安装器生成 .exe.sig。正式工作流核对签名、版本、文件名和摘要，自动将两端附件放入同一份正式发布。不要单独上传内测包。
3. 早期 Windows 0.1.32 内测包不识别统一标签。实测前先覆盖安装支持统一发布的 0.1.32，再从首页检查下一正式版本。macOS 0.1.32 正式版可直接检查。两端应显示同一更新说明、各自的下载大小。
4. Tauri 更新签名不替代 Authenticode，Windows 可能提示未知发布者。当前不要求购买证书。安装器签名后不能修改。正式发布后可用 scripts/verify-windows-release.ps1 结合受信公钥独立复核。

## K5 双平台验收

- 自动化覆盖首页入口、后台进度、平台提示、版本选择、错误签名、篡改和跨平台混用。Windows 在临时目录签名安装器副本并验证篡改拒绝，清理后只分发原始内测包。升级夹具以 /S /UPDATE 安装，普通重装仍用 /S。macOS 用临时应用包验证安装与失败保护。
- 两台真机使用相同素材，分别检查首次启动、模型下载转后台与恢复、离线重开、转写、标点、字级删除恢复、撤销重做、试听和导出。检查缓存释放、项目回收、外链原件不变、CLI 重新连接。对照浅深色、键盘焦点和平台快捷键。
- 从已支持更新的旧版检查更高的签名版本。确认稍后、断网重试、后台查看进度、验签后确认、系统拦截或取消、成功重启及版本号。检查工程、素材、模型和设置保留。Windows 核对无黑框，macOS 核对原有渠道和公证提示。仅可在隔离测试环境模拟损坏或中断，禁止为测试向正式渠道推送坏包。
