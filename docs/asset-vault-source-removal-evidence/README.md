# 资产库索引目录移除验收

使用实际 FileLane 工作区，独立无头 Chromium 和模拟原生 IPC 数据；没有接触用户素材或目录。本测试不宣称 Windows 文件系统与 SQLite 持久化已实际验证，原生行为单独由后端测试验证。

- [索引目录行内移除按钮](source-remove-entry.png)
- [安全确认](source-remove-confirm.png)
- [6 项浏览器结果](results.json)

复测（项目根目录，Python Playwright、Chrome、已有依赖）：

```powershell
python -B scripts/test-asset-indexed-source-browser.py
bun run vitest run src/plugins/feature-public-archive/logic/vaultSearch.hook.test.tsx src/plugins/feature-public-archive/logic/assetSearch.test.ts
bun run typecheck
bun run guard:plugins
```

测试记录：6 项 Chromium 通过，两个定向单测文件 11/11，类型检查通过，项目架构守卫 38/38。使用 sessionStorage 模拟后端来源记录持久化，仅用于检验前端重新加载；真实持久化由 Rust 测试承担。此处的来源及文件路径均为合成数据。

原生后端复测：`cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib plugins::asset_vault::`，最终 55/55 通过（新增 4 项）。真实移除 IPC、数据库重开/持久化、监控停止、旧扫描不可重插、重叠来源保留、重新索引、离线目录、Eagle 模式和托管目录保护均使用隔离 Windows 临时目录验证；原始样本内容逐字节一致。未操作用户现实资产库。
