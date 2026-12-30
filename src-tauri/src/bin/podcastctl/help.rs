const CATALOG: &str = "podcastctl --project PATH COMMAND [OPTIONS]
  remote cloudflare --mode status|install|remove   管理 Cloudflare 网络组件
  remote serve --project PATH [--mode local|lan|cloudflare] [--input PROJECTS.json] [--control]    --control 从标准输入逐行读取 JSON，支持 list、invite、cancel、revoke。前台共享项目，可追加工程路径数组，Ctrl+C 停止
  perf speech --quick|--matrix --input MEDIA  Apple Silicon 内置：6/48 轮静音 ONNX 对照，固定第 0 流，结果保存到下载目录；用 --check 代替 --input 检查入口
  perf speech --input MEDIA --backend onnx --timeline [--stream N]  含波形时间线和仅语音对照，最多 10 分钟
  perf speech --input MEDIA --backend onnx --compare-pipeline [--stream N] [--pairs 1..4]  同时扫描波形，对比原串行队列与多级流水的时间线，最多 10 分钟
  perf speech --input MEDIA --backend onnx --compare-pipeline-seek [--stream N] [--pairs 1..4]  同上，另含最多三次无声跳听取样
  perf speech --input MEDIA --backend onnx --pipeline-matrix 144,244,162j [--stream N]  诊断构建，依次指定备料窗数、转写线程、对齐线程，j 表示静音跳听
  perf speech --input MEDIA --backend onnx --compare-prefetch [--stream N] [--pairs 1..4]  独立临时工程，默认关开开关四轮
  demo status|preview --live              仅 macOS 开发版；空闲首页使用临时工程预览，不接收文件路径
  storage inspect                         查看应用存储
  storage downloads [--apply]             仅清理中断下载，放弃续传（Windows 执行时加 --id 预览返回的 token）
  storage models|reset|uninstall [--apply]  仅旧版兼容构建；默认预览，保留 Codex 技能和集成
  update verify --input DIRECTORY        验证本地签名更新包（macOS）
  update check [--input LOOPBACK_URL]     检查构建时指定的更新源（Windows x64 安装版支持内置源）
  update download --output FILE [--input LOOPBACK_URL]  下载并验证升级包
  components setup [--id speech] [--input DIRECTORY_OR_URL]  Windows 安装版用 --id speech 下载转写、对齐、语音检测和标点模型，--input 仅接受本地模型目录；Mac 默认安装语音和标点
  components catalog [--input DIRECTORY_OR_URL]  检查签名、版本与下载大小
  components repair [--id ID] [--input DIRECTORY_OR_URL]  校验并修复模型
  components list                         查看本机模型与组件和逐项进度
  components profiles                     查看本机推理后端与转写就绪状态
  components select --id HASH|apple-coreml|onnx-cpu|python|auto 切换推理后端或恢复自动（Core ML 只由兼容 Apple 芯片正式包提供）
  components activate --id apple-coreml|onnx-cpu  校验并启用已安装的转写模型，不自动下载
  components inspect|install|remove --id cleanup  可选口癖模型，安装可传 --input DIRECTORY，progress 查询进度
  components inspect|install|update --id runtime|sensevoice|sensevoice-coreml|align|vad|punctuate|media|speech [--input DIRECTORY_OR_URL]
  components pause|remove --id runtime|sensevoice|sensevoice-coreml|align|vad|punctuate|media|speech
  components install|repair|remove --id sensevoice|align  Windows 转写与对齐可分别维护，安装和修复可加 --input DIRECTORY
  components install|repair|remove --id vad|punctuate  Windows 安装版可单独管理语音检测和标点
  components pause --id setup             暂停在线批量安装
  media probe --input MEDIA               list every audio stream and its timing
  project current                        查找桌面已打开的工程，无需路径
  project create                         指定 --project 文件路径创建空工程
  project create --output DIRECTORY --name TITLE  在父目录中新建同名工程文件夹，不需要 --project
  project files                           show generated cache and missing sources
  project save-as --output FILE.podedit
  project package --output NEW_FOLDER
  project delete [--apply --id TOKEN]     预览项目回收路径；确认后将专属目录或单个工程移到废纸篓或 Windows 回收站
  project delete-file --apply             旧命令，永久删除单个项目文件，不删除所在文件夹
  project relink --input FOLDER
  project rename --text NAME
  project from-audio --input AUDIO [--output DIRECTORY] [--name TITLE] [--no-speech | --processing JSON]
  speech plan --project FILE  restored 表示已恢复版本，不自动重复精剪
      准备一段本地录音。默认只取主音轨，交给桌面打开并转写。
      desktop.delivery 表示交接状态，projectOpened 为 true 才确认桌面已打开。
  project ingest --input items.json [--apply] [--no-speech]  register referenced media (apply also appends)
  project import --input PROJECT         import registered media and track documents
  asset add --input MEDIA [--primary-stream INDEX]
  asset set-primary --asset ID --primary-stream INDEX [--base-revision N]
  asset list                             list project media and alignment status
  track import-srt --asset ID --stream INDEX --input subtitles.srt
  track put-document --asset ID --stream INDEX --input document.json
  track read-document --asset ID --stream INDEX
  track read-page --asset ID --stream INDEX --max-chars N [--offset N] [--base-revision N]
  speech enqueue|align|annotate|punctuate|pause|resume|retry-failed|cancel|retry --asset ID --stream INDEX
  speech focus --asset ID --stream INDEX --start-us N
  speech retry --asset ID --stream INDEX --cue ID[,ID...]   暂停时仍可对齐指定句，批量任务等待继续
  speech prepare|cues|models
  speech supplement  主动补排缺少的转写、字界和可用标点，不改导入设置
  speech status                           manualQueued / manualRunning 为手动对齐片段数
  speech issues --asset ID --stream INDEX --stage STAGE --state review|failed [--offset N] [--limit N]
    转写接缝返回默认正文 current（如有）和候选 text。
  speech review-audio --asset ID --stream INDEX --start-us N --end-us N --output WAV
  speech review-detail --id ID [--cue ID]
  speech resolve-review --input decision.json
  speech repair-review --asset ID --stream INDEX [--stage STAGE]
  speech repair-start --asset ID --stream INDEX
  speech apply-start-repairs --asset ID --stream INDEX --input PROJECT
  speech handoff --project FILE --project-id ID   交给桌面转写，不等待完成。Windows 已连接的用户 CLI 可启动安装版
  speech run [--keep-warm]                 Windows 安装版支持受管模型，显式配置优先，缺模型时保留队列
  track add-mark --asset ID --stream INDEX --base-revision N --input mark.json
  track set-structure --asset ID --stream INDEX --base-revision N --input entry.json
  track delete-words --asset ID --stream INDEX --base-revision N --input ids.json
  track waveform --asset ID --stream INDEX
  track preview --asset ID --stream INDEX --start-us N --end-us N --output WAV
  snapshot list | snapshot create --text NAME
  snapshot restore --id ID --base-revision N [--base-change N]
  snapshot rename --id ID --text NAME
  snapshot delete --id ID --apply
  project init --input project.json       create from aligned sample data
  project status                         project and sequence revisions
  document info
  document read [--max-chars N] [--cursor CURSOR] [--section REF] [--mark REF] [--emotion NAME]
  document read --source [--offset N] [--limit N]
  document find --text QUOTE [--section REF] [--limit N]
  document organize --input changes.json [--operation-id ID]
  document correct --input correction.json
  document delete-text --input quotes.json [--apply [--operation-id ID]]  相邻文字合并内部全部音频，分条引文按成片顺序处理，截短单元整选只删保留部分
  document align --input quote.json
  document traces [--id ID]
  document suggestions [--input request.json] [--output NEW_DIRECTORY]  自动精剪 fine、fine_status、fine_stop，剪口平滑及审阅建议
  document patch --input changes.json [--brief] [--check | --output NEW_DIRECTORY | --apply-plan PLAN]
  document export --input selection.json --output WAV
  outline read | outline add|update|remove --input heading.json
  paragraph split|join --input paragraph.json
  mark types | mark find [--preset NAME] [--type TYPE] [--origin SOURCE] [--section REF]
  mark add|update|remove --input mark.json
  intent submit --input intent.json      baseRevision, title, operations
  intent read | intent approve --intent ID
  edit apply --intent ID | edit undo --base-revision N [--operation-id ID]
  wave read --asset ID
  wave prepare --asset ID [--stream INDEX]
  wave cache-read --asset ID --base-revision N [--stream INDEX] [--source]
  wave cache-budget --mib 512|1024|2048|4096|8192|16384
  wave clear-cache
  wave delete --asset ID --base-revision N --start-us N --end-us N
  wave move --asset ID --base-revision N --start-us N --end-us N --before-us N
  wave mute --asset ID --stream INDEX --base-revision N --start-us N --end-us N [--keep-streams I,J]
  wave preview --asset ID --base-revision N --start-us N --end-us N --output WAV [--stream INDEX]
  wave play --asset ID --base-revision N --start-us N [--end-us N] [--stream INDEX] [--source]
  wave play-series --asset ID --input seeks.json [--follow-latest]
  wave export --asset ID --base-revision N --output WAV [--stream INDEX]
  timeline read [--asset ID]
  timeline document                        read main sequence words with retained audio (partial and characterTimed are independent)
  timeline changes --after N
  timeline operation --id ID
  timeline cache-read --base-revision N
  timeline gap-review --base-revision N --input trace.json  检查同次删除之间未转写的成片间隔，不修改工程
  timeline deleted-audio --base-revision N --input window.json  查看删痕原音窗口及选中文字对应帧
  timeline deleted-audition --base-revision N --input range.json --output WAV  试听完整文字选区 selection，按 range 分页；contextRange 标明带上下文的完整帧选区
  timeline cut-audio --base-revision N --input target.json [--detail]  读取单端剪口；可选局部波形与词句，微调跨完整词句同步正文
  timeline cut-audition --base-revision N --input join.json --output WAV 试听该端连续保留的原音
  timeline edit --base-revision N --input operation.json  insert_asset, move_range, restore_move, restore_delete, restore_delete_audio, restore_delete_group, restore_delete_selection, repair_delete_gaps, delete_ranges, edit_cut_audio
    restore_delete_audio  按 deleteId 恢复删痕内的相对帧范围 range [start,end)，上限 audioFrames
  timeline compose --base-revision N --input clips.json
  timeline locate --asset ID --stream INDEX --word ID
  timeline preview --base-revision N --start-us N --end-us N --output WAV
  timeline play --base-revision N --start-us N [--end-us N]
  timeline play-series --input seeks.json [--follow-latest]
  timeline export --base-revision N --output WAV
  edit redo --base-revision N [--operation-id ID]
    重做桌面记录时保留后续独立编辑，冲突时返回 UNDO_CONFLICT。
Command responses use the versioned JSON envelope.
";

const ROOT: &str = " · podcastctl
  remote serve --project PATH    网页剪辑
用文稿剪辑本地 .podedit 项目

  podcastctl --project PATH COMMAND [OPTIONS]

  project current                发现桌面工程，无需路径
  --project PATH --project-id ID  固定后续操作的工程
  agent read / work              转写中分批阅读、报告 Codex 工作阶段
  document info / read / find    看字数、读稿、找原话
  outline read / mark find       读大纲、查标记
  document organize              整理标题、段落和标记
  document patch                 按原话预览、删除、调序、应用剪辑
  document correct               校正转写，保留原音
  snapshot list / create / rename         查看和创建快照
  edit undo                      撤销上次剪辑
  timeline export                导出整集 WAV
  document export                按原话导出局部 WAV

  建议流程：读稿 → 确认剪辑意向 → 预览并应用 patch → 确认导出
  podcastctl document patch --help   参数、示例与错误处理
  podcastctl help advanced          素材、多轨、语音处理、缓存与兼容命令
  podcastctl storage --help         管理存储和卸载
  podcastctl update --help          检查并下载应用更新
  podcastctl components --help      管理本机模型与组件
  podcastctl agent --help           安装 Codex 技能、检查连接与交接项目
";

const ADVANCED: &str = "进阶命令 · podcastctl GROUP --help 查看参数
  project / asset / media              项目管理、素材入库与媒体探测
  track / timeline / wave              源轨、时间线、试听、导出与缓存
  speech                               转写、对齐、补标点与任务控制
  document / outline / paragraph / mark  文稿、结构、标记与局部导出
  edit / intent / snapshot             撤销重做、旧版意向与快照
  agent                                Codex 集成与工程交接

  podcastctl help all                  完整兼容命令目录
";

const AGENT: &str = "  agent status                        检查本机 CLI 和 Skill、安装来源、渠道、语音程序与媒体工具
  agent install [--id TICKET]          安装或更新用户级 CLI 和 Skill，失败时回滚。移动应用后请重新连接
  agent sync                          恢复中断的同步，仅对来源一致且可核验的正式版执行升级
  agent skill-status                  只读核对已安装和内置 Skill 版本
  agent skill-open                    用系统打开 Skill 安装根目录
  agent skill-restore --apply --id TICKET  确认备份并恢复有本机修改的 Skill
  agent follow --stage status|on|off   查询或设置跟随 Codex 阅读位置（默认关闭）
  agent updates --stage status|on|off  查询或设置本机公开进度消息（默认开启）
  agent work --stage STAGE [--id ROUND]   上报 Codex 工作阶段或查询 status
  agent read --project PATH [--after ID | --cursor TOKEN] [--max-chars N]   固定本轮正文，分页或增量阅读
  agent read --project PATH --stage status | save --id ID --input NOTES.json
  agent progress --project PATH [--input notes.json]   读写本机工作进度
  agent handoff --project PATH         生成当前工程的 Codex 提示
  agent bind-session --project PATH [--thread LINK]   关联本地 Codex 调试会话
";

const DETAILS: &[(&str, &str)] = &[
    (
        "agent work",
        "首次 reading、analysis、selection、organize、editing、saving 返回轮次 id；续报传 --id，结束用 done、waiting 或 failed。status 仅读取本会话的状态与窗口观测。\n",
    ),
    (
        "agent read",
        "首次冻结当前成片正文；按 nextCursor 读到 null。用 --stage save --id ID --input notes.json 保存摘要对象，--stage status 取 savedId，下一轮 --after savedId 仅读变化。不能用于提交编辑。\n",
    ),
    (
        "project current",
        "仅 current 非空时自动选择。后续命令传 --project PATH --project-id ID。多工程请从 projects 选择。\n",
    ),
    (
        "agent progress",
        "用 revision、change 和自定义进度字段写入 JSON。stale 为真时复读相关正文。\n",
    ),
    (
        "agent bind-session",
        "绑定当前 Codex 会话，也可传本地会话链接或 ID。绑定记录供桌面开发菜单使用。建议同时传 --project-id。\n",
    ),
    (
        "document correct",
        r#"校正文字，不删除声音。重新获取版本和对齐情况。
{"baseRevision":3,"baseChange":9,"at":{"quote":"误写原文"},"text":"正确文字"}
"#,
    ),
    (
        "document align",
        r#"仅对引文命中的字幕补齐字级边界。会更新对齐，完成后重读版本再预览。
{"quote":"重复的原话","precededBy":"相邻前文"}
"#,
    ),
    (
        "document info",
        "返回 projectId、revision、change、durationMs、字数、大纲、标记、transcription 和 alignment。transcriptionState 表示主序列转写状态，alignment.remainingChars 是缺少完整字界的字符数。先用它判断读取范围。\n",
    ),
    (
        "document read",
        "按 Unicode 字符分页。nextCursor 非空时，用同样的筛选继续读取。\nJSON 示例调用：podcastctl --project episode.podedit document read --max-chars 2400\n",
    ),
    (
        "document find",
        "输入原话，返回命中的段落、偏移和前后文。重复原话可用紧邻上下文区分。\n示例：podcastctl --project episode.podedit document find --text '我们先说开场'\n",
    ),
    (
        "document organize",
        "一次事务写入文稿结构。唯一原话无需 paragraph，可加 precededBy、followedBy 或 from / through。版本字段从同一次 document read 或 document info 取得。带 --operation-id 可安全重试相同批次，用 timeline operation --id ID 查询回执。\n{\"baseRevision\":3,\"baseChange\":9,\"operations\":[{\"op\":\"add_heading\",\"at\":{\"quote\":\"欢迎收听\"},\"level\":1,\"title\":\"开场\"}]}\n",
    ),
    (
        "document suggestions",
        "无参数列出建议。analyze 默认分析全部类别，可分别传 false 关闭。按 style natural、compact 或 custom（minMs、keepMs）生成候选。cleanup 选 conservative、balanced（默认）或 aggressive。enhance=true 启用可选本地口癖模型。fine 直接应用并返回任务 ticket，兼容 analyze + automatic=true。pauses=false 关闭停顿，fillers、repeats 开启删词。fine_status 查询，check=true 附带语音任务和精剪可用性，fine_stop 传 ticket 停止。smooth 用 enabled 开关主序列剪口平滑。两者都需要 revision、change。--input 指定 op 为 submit、preview、apply 或 dismiss 的 JSON。写操作需要 revision、change。submit 使用 batch 和 items（kind、operation）；其余使用 ids。preview 可用 --output 新目录试听；apply 另需相同预览的 plan。冲突后重新读取，不自动重放。详见 docs/cli.md。",
    ),
    (
        "document patch",
        "--brief 精简预检和提交回执，预览仅列剪口、时长、操作与试听。--check 只读逐项诊断，不签发计划。正常预览得到 plan，再用相同 JSON 和 --apply-plan PLAN 应用。--output NEW_DIRECTORY 保存接点试听。\n{\"baseRevision\":3,\"baseChange\":9,\"operations\":[{\"op\":\"delete\",\"at\":{\"quote\":\"我我\",\"followedBy\":\"觉得\"}}]}\n长选区 at 可写为 {\"from\":{\"quote\":\"开头\"},\"through\":{\"quote\":\"结尾\"}}，包含两端。返回 beforeMs、afterMs 和剪口 joins。delete、replace、move 可带 reason，预览和痕迹均保留它。\n另支持 move（before 放置锚点，null 追加）与 replace（按原顺序保留已有语音）。\nAMBIGUOUS_TEXT：补紧邻的前后文。VERSION_CONFLICT / STALE_TEXT_RANGE：重读并重新预览。ALIGNMENT_REQUIRED：等待或补齐字级对齐。\n",
    ),
    (
        "document traces",
        "列表按当前成片位置排序，--id 查询一处。frame 和 fromFrame 以 sampleRate 为单位。restore_delete / restore_move 用原痕迹的 deleteId / moveId 和最新 revision。带原音区间的删除按当前剪口独立恢复，无需先恢复相邻删除。旧痕迹可能无 reason。\n",
    ),
    (
        "document export",
        "按当前成片的指定原话或 from / through 首尾引文导出选段，用 --input 指定选段 JSON、--output 指定 WAV。不接受时间或源轨选项。整集请用 timeline export。\n{\"baseRevision\":4,\"baseChange\":10,\"at\":{\"quote\":\"指定原话\"}}\n",
    ),
    (
        "timeline export",
        "导出当前主序列的完整成片。--base-revision 使用最新版本。不接受时间范围、选段 JSON 或源轨选项；按原话选段请用 document export。\n示例：podcastctl --project episode.podedit timeline export --base-revision 4 --output episode.wav\n",
    ),
];

pub(super) fn requested(args: &[String]) -> Option<Vec<&str>> {
    let mut words = Vec::new();
    let mut args = args.iter();
    let mut requested = false;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--project" | "--project-id" => {
                args.next();
            }
            "-h" | "--help" => requested = true,
            "help" if words.is_empty() => requested = true,
            "--json" => {}
            word => words.push(word),
        }
    }
    requested.then_some(words)
}

pub(super) fn render(topic: &[&str]) -> Option<String> {
    let root = || format!("{}{ROOT}", podcast_desktop_lib::product_name());
    match topic {
        [] => return Some(root()),
        ["advanced"] => return Some(ADVANCED.into()),
        ["all"] => return Some(format!("{}\n{CATALOG}\n{AGENT}", root())),
        [_, ..] if topic.len() > 2 => return None,
        _ => {}
    }
    let matching = CATALOG
        .lines()
        .chain(AGENT.lines())
        .filter(|line| {
            line.trim().split(" | ").any(|part| {
                let mut words = part.split_whitespace();
                words.next() == Some(topic[0])
                    && topic.get(1).is_none_or(|command| {
                        words.next().is_some_and(|operations| {
                            operations.split('|').any(|op| op == *command)
                        })
                    })
            })
        })
        .collect::<Vec<_>>();
    if matching.is_empty() {
        return None;
    }
    let detail = DETAILS
        .iter()
        .find(|(name, _)| *name == topic.join(" "))
        .map_or("", |(_, detail)| *detail);
    let usage = if topic == ["project", "current"] {
        "podcastctl project current"
    } else if topic[0] == "storage" {
        "podcastctl storage COMMAND [--apply]"
    } else if topic[0] == "update" {
        "podcastctl update COMMAND [OPTIONS]"
    } else if topic[0] == "components" {
        "podcastctl components COMMAND [OPTIONS]"
    } else if topic[0] == "agent" {
        "podcastctl agent COMMAND [OPTIONS]"
    } else {
        "podcastctl --project PATH COMMAND [OPTIONS]"
    };
    Some(format!("{usage}\n{}\n{detail}", matching.join("\n")))
}
