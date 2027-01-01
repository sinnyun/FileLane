# 资产库 AI 交互验收索引

对应现行[资产库 AI 助手使用说明](../asset-vault-ai.md)；用于后续重现 UI 与能力边界，不是实测用户生产库或本机模型推理的证据。

| 功能 | 证据 | 独立复测 |
| --- | --- | --- |
| 首次使用与 AI 助手 | [说明及 4 张实际 UI 截图](assistant/README.md) | `python -B scripts/test-asset-ai-assistant-browser.py` |
| 搜索、以图搜图及专业筛选 | [说明](search/README.md)、[结果](search/results.json) | `python -B scripts/test-asset-search-browser.py` |
| AI 详情、单素材和批量审核 | [详情](review/01-asset-ai-detail.png)、[限定素材审核](review/02-scoped-visual-review.png)、[结果](review/results.json) | `python -B scripts/test-asset-ai-detail-review-browser.py` |

在项目根目录运行，需已安装项目依赖、Python Playwright 和 Chrome。每个脚本以独立 Vite 进程和临时浏览器环境加载真实项目组件，使用合成数据/模拟桥，不访问实际资产或模型服务，截图与日志目录由第一行 `EVIDENCE` 给出。首次配置、后台授权、远程查询及 UI 适配的独立单元与后端测试命令见助手与搜索子目录说明。详情/审核单测：`node node_modules/vitest/vitest.mjs run src/plugins/feature-public-archive/components/AssetAiInspectorSection.test.tsx src/plugins/feature-public-archive/components/AssetAiReviewPanel.test.tsx`。真实模型能力需服务明确声明并实际推理验证；不能从截图推定真实检索准确度、实际库索引速度或在线状态。

## 合并验收（2027-01-01）

- `bun run typecheck`：通过。
- `bun run guard:plugins`：38/38。
- `bun run vitest run src/plugins/__tests__/archive-workspace.test.tsx src/plugins/__tests__/feature-public-archive.test.tsx src/plugins/feature-public-archive src/core/file-tools/__tests__/external-drop.test.ts`：14 个文件、77/77。
- `cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib plugins::asset_vault::`：Windows 原生资产库 51/51（临时 SQLite、本机模拟 HTTP 服务）。
- 上表三个无头 Chromium 脚本在合并后的代码分别复跑：8/8、7/7、5/5。
- [共享工作区外壳回归](shell/README.md)：`python -B scripts/test-action-icons-browser.py`，浏览、项目、项目库及设置共 97 个交互/图标样本通过；修正的是之前重构设置界面后过时的测试选择器。

未连接用户实际模型、未处理生产资产库，也未实测模型检索质量、大规模索引速度或原生 WebView2 实际桌面操作。
