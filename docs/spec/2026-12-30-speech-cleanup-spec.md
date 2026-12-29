# R5 中文口语清理

沿用精剪面板和 suggestions analyze。cleanup 取 conservative、balanced（默认）、aggressive，独立于停顿 style。界面一键精剪默认开启两类文字清理，允许关闭，原有 CLI 缺省仍只自动压缩停顿。仅建议不改序列。统计按源素材隔离，无说话人身份推断。

复用 MIT jieba-rs 词典及词性、strsim 编辑距离和现有 Patch。video2script 有非商业限制，通用重复检测不能区分妈妈和结巴。只实现把候选映射到连续原字、按停顿及词性选择和保护剪口的业务规则。避免改写原话，不复制外部剪辑器代码。保留原生 VAD、字级定位、必留、忽略、事务和撤销约束。

验收包括多次结巴、正常叠词、数字否定、口癖与指代、改口和重复开头、跨素材和已剪边界、无模型、不同强度、CLI 与窄屏请求、试听导出和撤销。真实文稿在仓库外评测，分别记录文字覆盖和音频结果。

## 实现和验证

- 口语检测在 manuscript/cleanup.rs 完成，分词词典按需加载。连续原字检测最多向后看 48 个单元，编辑距离只比较起始相同且在标点处重启的短片段。每个候选保留源单元，不拆分对齐不完整的转写。口癖按源素材统计固定的连接表达及停顿，至少出现三次才计为高频。无法自动发现任意新口癖。
- 同一批内使用删前定位通过的首字身份和长度，在上下文被相邻剪口改变时重新生成引用，并再次核对所有原字、原始时间及来源的指纹。外部操作、跨版本过期建议和必留标记不可绕过检查。连续停顿可共用一个边界字。
- 运行 scripts/test-fine-edit.mjs 覆盖无模型建议、试听与导出。设置 HATECUT_TEST_ADJACENT=1 验证相邻删除。设置 HATECUT_BROWSER_DRIVER 指向 Playwright 入口验证手机。正式模型借用环境运行 scripts/test-auto-edit.mjs，或设 HATECUT_TEST_CLEANUP 指向一段包含结巴的录音，检查两档自动精剪、重复请求、原字源位置、逐字 PCM 和撤销。均使用测试工程。
- 仓库外评测可将 HC_WORDS 指向字级数组的数组（每单元含 text、startUs、endUs），HC_RESULTS 设为新输出路径。运行 cargo test --manifest-path src-tauri/Cargo.toml --lib local_corpus -- --ignored。输出按保守、均衡、积极分别记录半开下标范围和类型，仅测识别层。
