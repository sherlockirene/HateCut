# 调用约定

使用用户指定的 CLI，否则优先当前用户目录下的 `.local/share/podcast-desktop/agent/podcastctl`（Windows 加 .exe），再尝试 PATH。找不到时提示首页「连接 Codex」。首次检查 `agent status` 的 compatible 和 skillMatches，旧版不支持时请重新连接，保护自定义文件。首页提示 Skill 可更新时，可同时更新随包 CLI；桌面的操作回执不改变命令输出。缺少预期命令时查对应子命令帮助，缺能力就说明需更新的入口，不猜参数或改用界面。命令帮助是纯文本，业务读取 JSON 的 ok、result 或 error.code。

`project current` 返回 current、projects。后续命令统一带 `--project "$P" --project-id "$ID"`，值取 current.path、current.projectId 或用户选中的 projects 项。用户给路径时首次 document info 取 projectId。PROJECT_CHANGED 或工程丢失时停止写入。不要把工程路径交给 shell 当代码执行。没有活动工程时仍可按指定录音或工程路径继续；候选不唯一才让用户选择。后续保持原工程绑定。下列命令省略二进制及工程参数。JSON 存在本机独立临时目录，不把整篇文稿复制到工作区。

- 制作任务确认工程后，先执行一次 `agent bind-session --project "$P" --project-id "$ID"`，包括通过 project current 找到的工程。CLI 从当前 Codex 环境自动取会话 ID，记录仅供本机调试。同一工程与会话可安全重复登记。环境没有会话 ID 或绑定失败时继续用户任务。
- `document info` 读 durationMs、charCount、sectionCount、markCount、alignment、transcription。textCoverageMs 是字幕覆盖的声音区间，静音不在内。ASR 未完成时明确已读范围，不把空白当可删内容。
- `document read --max-chars N` 自选页长，可加 --section、--mark、--emotion。续页传 --cursor 和相同筛选。用 `document find --text "原话"` 查上下文。不要从源轨或 SRT 代替剪后正文。
- 修改前 `snapshot create --text "粗剪前 · 访谈主题"`，保存返回的快照编号。失败时先解决再批改。用同一份最新回复的 revision、change 填 baseRevision、baseChange。
- 选择器 at 可以是 {"quote":"嗯，","precededBy":"当时","followedBy":"我觉得"}，前后文均可省略，必须紧邻。长选区可写 {"from":{"quote":"起句"},"through":{"quote":"尾句"}}，含首尾。每端各自唯一，支持上下文。保留原标点。paragraph 仅作同版本消歧。不要推算时间。移动 before 取落点原话，null 表示末尾。
- `document patch --input edits.json --check --brief` 检查复杂批次。issues.index 从 0 开始，模拟跳过失败项，调整后重新预览。简单操作直接预览。操作按顺序解析，前一刀会改变后一句的紧邻上下文。

```json
{"baseRevision":3,"baseChange":9,"operations":[
  {"op":"delete","at":{"from":{"quote":"我们试音"},"through":{"quote":"现在好了"}}},
  {"op":"replace","at":{"quote":"我我觉得"},"target":"我觉得"},
  {"op":"move","reason":"先交代事件起因","at":{"quote":"这是我的结论。"},"before":{"quote":"最后一个问题"}}]}
```

`document patch --input edits.json` 返回 plan、changes、beforeMs、afterMs。读 original、removed、joins 后，用同一文件执行 `document patch --input edits.json --apply-plan PLAN --brief`。已通读的长段可用 --brief 只看剪口，定位存疑时仍看完整预览。预览加 --output 新目录生成剪口原声及剪后试听。
- AMBIGUOUS_TEXT / UNKNOWN_RANGE 用 find 复核相邻原话。重复无法区分时不要猜。STALE_CURSOR / VERSION_CONFLICT / STALE_TEXT_RANGE 重新定位再预览，避免重复执行已生效的操作。
- ALIGNMENT_REQUIRED 或 replace 无法保留完整单元时，对最小相关原话调用一次 `document align --input quote.json`，文件只含选择器。重读后重新预览。模型失败或目标需新增语音则保留原声，不扩大删除范围。
- `edit undo --base-revision N` 仅用于确认最后一批属于当前任务时。恢复指定版本先 snapshot list 核实，再 snapshot restore --id ID --base-revision N，告知用户会回退该版本后的编辑。


## 工作阶段

- 在确认对象后，首次读稿执行 `agent work --stage reading`，保存返回的 id 为 ROUND。若直接分析或剪辑则用实际起始阶段。随工作变化调用 `agent work --id "$ROUND" --stage analysis`。阶段可用 reading（阅读）、analysis（梳理）、selection（选材）、organize（写大纲）、editing（剪辑）、saving（保存进度）。仅报实际工作，不为演示空跑。每页读取已有反馈，不逐页重新开始。
- 回答前带同一个 --id 报 done（本轮完成）、waiting（等用户取舍）或 failed（无法继续）。超过三分钟无上报会淡出，STALE_WORK 时不在同一轮反复抢焦点。不自动轮询。诊断可见性用 `agent work --stage status`。window 为最近一次本轮激活后采样，frontmost、focused、visible、onActiveSpace、unoccluded 应为真，minimized 应为假；缺值表示未知。不要用光晕组件状态推断用户看见了。

## 批量整理与恢复

- 每页存 stage=reading、revision、change、页长、nextCursor、本页 text 数组的 SHA-256、摘要、候选 at 和取舍理由。页文件保留在任务私有临时目录。恢复时先读当前版本笔记。同版从游标继续；同一版本分支改稿后重新分页比较指纹，只复用匹配前缀的判断。明确开始新任务时重新验收选材。
- 写入前将 stage=ready_to_organize、编号、成片映射和完整输入存入进度。输入含 baseRevision、baseChange、operations；每条可为 add_heading（at、level、title、summary）、add_mark（at、kind、note）、split_paragraph 等。父子标题用不同的原话起点，否则同一位置后写的标题会覆盖先写的标题。保存一次带批次号的快照，用 document organize --input FILE --operation-id ID 提交。
- 待提交阶段中断，先查 timeline operation --id ID。已有回执就回读工程。没有回执且版本一致时重放原输入；版本变化时核实原话和现有结构，修改批次用新编号。核验大纲与标记后保存最新版本、回执、快照和映射。本轮正式粗剪尚未确认时进入 awaiting_direction；已确认并开始剪辑后进入 editing。
- `document correct` 只修正文字。导出须有用户明确授权，且只导出确认的范围：整集用 `timeline export --base-revision N --output FILE`；按原话选段用 `document export --input FILE --output FILE`，JSON 包含同一版的 baseRevision、baseChange 和 at。两个命令都从当前成片主序列导出，不读取所选源轨。不要把时间范围、源轨或选段 JSON 传给整集导出，也不要用时间或源轨参数替代选段 JSON。指代不清先核实，不能用整集代替选段。查验 WAV、采样数及范围，不覆盖已有文件。

## 粗剪批次与恢复

- 随进度保存轮次、用户已确认的本轮粗剪时长或区间、原数字含义、方向、逐节去向、下一章及当前 revision/change。没有确认记录的任务仍停在 awaiting_direction，不能据猜测开始删移。每批预览后、应用前保存补丁输入、plan、预期正文和痕迹变化。记录预览前已有的相关痕迹。提交成功后保存回执、实际时长和下一步。局部补读用 `document read --mark M1`、`--section` 或 `document find`。
- 中断后读取当前版本进度及 `document info`。若待提交批次的基线仍一致，复核计划后可用原补丁和 plan 应用。版本变了则先用 `document traces` 和局部原话核对痕迹、删除内容、移位及其顺序。确认已生效就补记结果并继续。无法确认时保留已生效的操作，只对尚需执行的范围重新定位和预览。Patch 的 plan 用于绑定预览，整理命令的 operation ID 用于查询回执。

## 剪辑建议

直接精剪时先读取 document suggestions 的 revision 和 change。用 document suggestions --input 文件传入 op=fine、同版 revision 和 change，按用户意图明确设置 pauses、fillers、repeats。确认 appliedCount、savedMs 和跳过原因，精剪前用 {"op":"fine_status","check":true} 检查 readiness.jobs 的转写范围和 vadReady。只处理部分录音时说明范围。完成后按 outcome 区分未执行、无候选和已跳过，按 breakdown 汇报实际处理。回执丢失查 fine_status，冲突后不自动重放。不得绕过人工恢复和必留保护。

仅当用户明确要保存待审建议时使用下面的 submit。先用 document suggestions --help 核对支持，旧 CLI 不支持时只在对话中展示，不改用直接剪辑。用 document read 核对同版原话、上下文、必留标记。写 JSON 文件后用 document suggestions --input 文件提交。示例中的版本和原话需换成实值。

```json
{"op":"submit","revision":3,"change":9,"batch":"episode-1-pass-1","items":[{"kind":"repeated_start","operation":{"op":"replace","at":{"quote":"我我觉得"},"target":"我觉得","reason":"保留完整起句"}}]}
```

batch 在工程内唯一，同批重试沿用原值。kind 使用 mark types 的候选类型，按字典要求填写 reason，必留区域不提交，每项 operation 沿用 document patch，须能独立定位，不重叠。每批至多 100 项。提交后 document suggestions 核对待审条目并提示打开「自动精剪 → 核对外部建议」。没有新的明确授权时不应用、不忽略。仅在用户指定处理时按 ids 预览并复核剪口，使用当前 revision、change 和返回的 plan 应用。版本变化或结果不明先重新读取。
