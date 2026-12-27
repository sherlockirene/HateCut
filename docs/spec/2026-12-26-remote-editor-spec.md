# 桌面托管的远程剪辑

当前实现与范围见 [网页和桌面共用编辑器](2026-12-27-shared-editor-spec.md)。原独立网页已移除。服务使用 Axum、rustls、qrcode 和 if-addrs，默认关闭。原始素材保存在桌面，文字、试听和下载会通过所选网络传输。只连接可信设备和隧道。一次共享配对一个浏览器会话，链接 5 分钟内有效，配对后会话最长 12 小时。停止共享后已提交的后台任务可能继续。

每份上传最大 512 MiB，支持 WAV、MP3、FLAC 或 M4A。新建的 HateCut-upload- 目录位于共享主工程旁，未指定主工程时位于应用数据目录下的 remote-projects。

## 自动化验收

在项目根目录先运行 `pnpm run build`，再构建 podcastctl。准备好 CLI 和 PATH 上的 ffmpeg。脚本默认使用 src-tauri/target/debug/podcastctl，也可用首个参数指定可执行文件。使用临时工程，避免并发占用本机 8765 端口。

| 命令 | 覆盖 |
| --- | --- |
| `node scripts/test-remote.mjs` | 拒绝未授权和重放、文字稿、试听、事务冲突、删除片段、恢复、撤销、重做、WAV 导出和上传隔离 |
| `HATECUT_TEST_LAN=1 node scripts/test-remote.mjs` | 绑定本机私网地址，核对临时证书指纹并配对，测试结束关闭 |
| `HATECUT_BROWSER_DRIVER=playwright-core node scripts/test-remote.mjs` | 需要本机 Chrome、可解析的 Playwright 模块和 openssl。只在回环地址模拟 HTTPS 代理，检查 375px 触屏布局、播放、编辑、上传、刷新与断网重连 |
| `HATECUT_TEST_SPEECH=/path/to/sample.wav node scripts/test-remote.mjs` | 需要已安装的模型，使用短语音验证真实队列和非空文字稿 |

## 手动验收

1. 在当前分支运行 `pnpm dev`，打开有文字和字级对齐的测试工程，进入主序列文字编辑器。点顶部手机图标，选择手机所在 Wi-Fi 的地址，开启局域网扫码。
2. 手机扫码，核对临时证书的指纹。无法核对时可用受信任的 HTTPS 隧道。第二个设备重复使用二维码应失败。关掉弹窗后应能继续使用。
3. 文字点播、拖动进度、连续试听超过 20 秒，确认手机发声、文字高亮。长按选择部分中文，删除、剪口试听、撤销、重做、试听已删除片段、恢复。观察电脑同步。再在电脑点击「接管编辑」后修改，手机自动刷新。验证另一端写入被拒绝，接管后恢复可写。测试前后原始音频内容应不变。
4. 上传短语音，查看进度和新文字。返回原项目确认内容不变。下载 WAV，核对播放顺序、时长和剪口。
5. 关闭局域网共享。将已启用身份验证的 HTTPS 隧道根地址代理到 `http://127.0.0.1:8765`，在桌面填写外部地址并生成二维码。关闭手机 Wi-Fi，使用移动网络扫码重复试听、剪辑和下载。切换飞行模式后检查重连。
6. 停止共享，确认原网页不能再读取、试听或提交。退出再打开桌面项目，确认已提交的修改仍在。分别在 macOS 和 Windows 主机上复测，手机优先验证 iOS Safari 与 Android Chrome。
