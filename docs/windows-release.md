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
2. 递增 package.json、Cargo.toml 及锁文件版本。官方安装版启动后在首页自动检查，也可手动检查。开发版不联网。推送产物的 unsigned-test 表示它本身不能作为更新分发。旧版没有此能力，需要手动安装一次支持更新的版本。
3. 使用 macOS 正式版相同的 Tauri 签名密钥。公钥文件来自构建时的 HATECUT_UPDATER_PUBLIC_KEY 仓库变量，不能改用开发公钥或待验证下载中的公钥。私钥仅在受控签名环境使用。暂不购买 Authenticode 证书，Windows 可能提示未知发布者。若以后启用，先完成 Authenticode 签名及时间戳，再做 Tauri 签名，预检时追加 -PublisherSha256。
4. 在已核对的发布提交，用 PowerShell 7 和 Node 24 执行。$installer 指向最终 NSIS 安装器，$previous 是上一正式版本。签名后不得修改安装器。

```powershell
$env:GITHUB_SHA = git rev-parse HEAD
$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
pnpm exec tauri signer sign -f $privateKeyFile --app-version $version $installer
if ($LASTEXITCODE) { throw 'Signing failed' }
./scripts/verify-windows-release.ps1 -Installer $installer -PreviousVersion $previous -PublicKey $trustedPublicKeyFile
```

5. 人工验收后，将 HateCut_X.Y.Z_x64-setup.exe 和同名 .exe.sig 一起放入 windows-vX.Y.Z 正式 Release。版本说明以 `- ` 开头。客户端与 Mac 共用 GitHub 最近一页发布列表，跳过草稿、预发布和缺少配套签名的版本。没有签名版本时不会提示升级。构建及预检均不会上传。

## K5 双平台验收

- 自动化覆盖首页入口、后台进度、平台提示、版本选择、错误签名、篡改和跨平台混用。Windows 在临时目录签名安装器副本并验证篡改拒绝，清理后只分发原始内测包。升级夹具以 /S /UPDATE 安装，普通重装仍用 /S。macOS 用临时应用包验证安装与失败保护。
- 两台真机使用相同素材，分别检查首次启动、模型下载转后台与恢复、离线重开、转写、标点、字级删除恢复、撤销重做、试听和导出。检查缓存释放、项目回收、外链原件不变、CLI 重新连接。对照浅深色、键盘焦点和平台快捷键。
- 从已支持更新的旧版检查更高的签名版本。确认稍后、断网重试、后台查看进度、验签后确认、系统拦截或取消、成功重启及版本号。检查工程、素材、模型和设置保留。Windows 核对无黑框，macOS 核对原有渠道和公证提示。仅可在隔离测试环境模拟损坏或中断，禁止为测试向正式渠道推送坏包。
