# Y7 随机累计剪辑

复用 Y6 固定音源、伪随机数生成器、CLI、浏览器和逐样本校验。Vitest 覆盖生成器和缩减器。项目未安装 fast-check，复用现有 CLI 驱动和经典 delta debugging 分块删除算法，以可序列化指令和相同失败签名为缩减条件。不中断原固定用例。只读写临时合成项目。种子、指令、出错步骤和缩减结果存放源码外，支持单独回放。按字界移动、删除、恢复、重复插入原素材、撤销重做、分支切换，检查正文、源帧、剪辑痕迹、实际音频及浏览器恢复。

## 运行与复现

使用编入当前前端的 podcastctl 和 FFmpeg，在仓库根运行。脚本末尾可选传 CLI 路径。浏览器检查沿用 Y6 的 HATECUT_BROWSER_DRIVER 环境变量。

```sh
HC_STEPS=300 node scripts/test-cumulative-edit.mjs
HC_SEED=1771 HC_STEPS=300 node scripts/test-cumulative-edit.mjs
HC_REPLAY=/absolute/path/to/reduced.json node scripts/test-cumulative-edit.mjs
```

仅设置步数时使用随机种子，输出种子供重放。不设三个参数时运行 Y6 固定用例。每步比较正文、长度和源帧，每 12 步及最后一步检查双声道样本，切换版本额外检查活动节点及完整痕迹。有浏览器时在最终工作区创建两个分支，分别验证窄屏与宽屏正文，在网页恢复后再校验音频。仅插入同一素材，避免引入外部文件。插入受长度上限约束。每轮撤销重做作用于本轮随机删除，深度历史另由 Y6 固定覆盖。

失败时在系统临时目录输出 original.json。先用新工程复验，稳定复现才持续更新 reduced.json。按相同阶段、异常类型、断言位置和 CLI 错误码缩减，结果是局部最小，不保证全局最短。长用例可设置 HC_SHRINK=0 保留原始步骤并立即退出。回放时使用相同代码和依赖版本，浏览器失败需要原驱动。临时目录可能被系统清理，应将需要长期保留的失败样例单独归档。
