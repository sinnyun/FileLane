# 文件夹 AI 索引维护交互验收

入口：资产库 → AI 助手 → 索引维护。截图由隔离的真实 Chrome、主程序实际入口及共享浮动面板生成；桥接层使用模拟资产库和模拟 AI 响应。未打开用户真实资产库、模型服务或桌面，也未修改用户资产数据。

## 复现

在项目目录运行：

- `bun run vitest run src/plugins/feature-public-archive/components/AssetAiFolderMaintenance.test.tsx`
- `python -B scripts/test-asset-ai-folder-maintenance-browser.py`

7 项组件定向测试通过；6 项实际浏览器验收通过。脚本会打印临时证据目录。

| 场景 | 截图 |
|---|---|
| 多选索引目录与有层级的虚拟文件夹；不允许选托管来源；默认包含子文件夹、保留 AI 自动整理关系 | [01-selection.png](01-selection.png) |
| 预览服务端去重素材数、已有 AI 数据项、建议数量及跨目录共享影响，自动滚到操作区 | [02-preview.png](02-preview.png) |
| 380px 窄窗口，标签分页、表单及报告不横向溢出 | [03-narrow-preview.png](03-narrow-preview.png) |

此外验收了取消清除、改变选项需重新预览、过期令牌被拒后可重预览、筛选不丢已选项、清除和重生成均只提交精确的目录 ID 与预览令牌、任务状态及运行中禁用执行、关闭重开无旧选择。组件测试覆盖无模型时仅清除、无命中时禁用执行、切换资产库及删除目录时失效旧范围。

本证据只说明真实前端入口及交互，不代表真实 AI 模型推理或 Rust 数据库行为；后端由其独立定向测试验证。

## 最终整体验收（2027-01-01）

- Rust：`cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib plugins::asset_vault::`，68/68；仅资产库范围。四项新维护测试覆盖去重、子目录、过期令牌、手工标注保护、后台清除锁定、事务回滚与真实 BridgeRegistry 入口；使用临时 SQLite 和本机模拟模型，原始文件字节不变。另有词表预览与真实写入一致性的回归。
- 前端：`bun run vitest run src/plugins/__tests__/archive-workspace.test.tsx src/plugins/__tests__/feature-public-archive.test.tsx src/plugins/feature-public-archive`，89/89（包含本维护组件 7 项）；`bun run typecheck` 通过，`bun run guard:plugins` 38/38。
- 无头浏览器：维护 6/6，AI 助手 9/9，资产搜索 8/8；分别执行 `python -B scripts/test-asset-ai-folder-maintenance-browser.py`、`python -B scripts/test-asset-ai-assistant-browser.py`、`python -B scripts/test-asset-search-browser.py`。
- 离线评估脚本自测 4/4：`python -B scripts/evaluate-vault-search.py --self-test`。

本次未清除、重建或访问用户真实资产库；尚未实测真实模型上的检索准确率和大图库吞吐。
