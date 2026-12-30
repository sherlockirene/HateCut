# AA1–AA5 发布前一致性
复用 SQLite、已有扫描器、上传回执与处理计划，无新组件或依赖。外部建议来源独立于名称，旧表读兼容且写入时迁移。分析与精剪共享来源、静音、恢复及必留保护，保留 Patch 锚点和原命令。上传重试绑定原计划，恢复旧版本不展示新版本完成状态。用短工程、现有快照和合同测试验证，禁止提交素材。

短回归使用 test-suggestions.mjs、test-fine-edit.mjs、test-remote.mjs。安装 sqlite3 的环境设置 HATECUT_TEST_LEGACY=1 启用旧表迁移用例。历史数据没有显式来源时，仍按原批次规则解释，不猜测修订已有记录。恢复非 off 导入计划后 speech plan 返回 restored，任务回执清空，继续使用现有语音队列。
