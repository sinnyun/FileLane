# 资产库内置基础测试：界面验收

- 实际入口：资产库 → AI 助手 → 词表与评测 → 内置基础测试。
- `python -B scripts/test-asset-ai-self-test-browser.py`：5/5，真实无头 Chromium、独立 Vite、模拟原生 IPC。全部截图均为合成数据，不代表实际模型准确率。未浏览或修改真实资产库、用户模型或桌面。
- `bun run vitest run src/plugins/feature-public-archive/components/AssetAiSelfTest.test.tsx src/plugins/feature-public-archive/components/AssetAiLab.test.tsx`：14/14（新增 7 项与原 7 项词表评测回归），覆盖基础/真实模型显式请求、远端和任务拦截、取消/重复请求、切库隔离、失败重试、版本化历史上限及脱敏。
- `01-entry.png`、`02-model-report.png`、`03-narrow-history.png` 分别展示入口、模拟失败实测报告和 380 px 窄屏历史报告。导出 JSON 与历史关闭重开经无头浏览器实际验证。

## 原生与真实服务验收（2027-01-01）

使用 FileLane 实际 BridgeRegistry、临时 SQLite 资产库、内置合成素材、实际视觉识别、AI 持久化与搜索代码入口。未读写用户图库或更改模型配置。真实模型报告 [修复前](native-real-model-before-fix.json) / [修复后](native-real-model-report.json) 均保存。

- 基础测试 10/10：中文标题、复合词、同义词、精确尺寸与格式、无结果场景、标签维度上限和置信度、分类白名单、自由描述保留与人工标注保护。发现自定义孤立词条覆盖内置同义词，修复后「木质客厅」可召回「实木家具 客厅」，不改变正式标签规则。
- 真实模型测试：19 项，17 通过、1 失败、1 跳过，总耗时 3.295 秒。Qwen3-VL 4B 实际保存三张图片的描述；其中木椅误识别为桌子，保留失败。Qwen3 Embedding 0.6B 实际生成 1024 维文本向量，合成小套件三条语义检索均 Top1，精确尺寸混合查询命中。图片向量未配置，不能视为通过。
- 另一个独立直连实验使用六张合成图、七条中文查询，人工准确描述 Top1 7/7，视觉模型描述 Top1 4/7，详见 [独立模型试验](../asset-vault-ai-real-model-pilot/README.md)。两套语料和入口不同，均非生产库准确率估计。
- 定向 Rust 回归 72/72，另有一项显式启用的真实模型测试成功执行并生成报告；TypeScript、插件守卫 38/38、前端定向 14/14、无头浏览器 5/5 均通过。

### 重复运行

程序内一键测试最方便。命令行开发验证在 `src-tauri` 作为当前工作目录执行，以使用该目录 Cargo 配置并避免不必要的全量重编译。

```powershell
Set-Location F:\AI\geren\FileLane\src-tauri
cargo test --locked --offline --lib plugins::asset_vault::ai::self_test::tests -- --nocapture
# 可选真实模型测试（确认本机服务可用且没有其他生产索引任务）：
$env:FILELANE_AI_SELF_TEST_CONFIG=Join-Path $env:APPDATA 'dev.filelane.desktop\asset-vault-ai.json'
$env:FILELANE_AI_SELF_TEST_OUTPUT=Join-Path $env:TEMP 'filelane-ai-self-test-report.json'
cargo test --locked --offline --lib plugins::asset_vault::ai::self_test::tests::actual_configured_model_self_test -- --ignored --nocapture
```

固定测试集和预期检查位于 `src-tauri/src/plugins/asset_vault/ai/self_test.rs` 与 `self_test/`。后续按版本管理 fixture，避免随报告结果改写真值。
