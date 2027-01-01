# 资产库搜索交互验收

Windows / 真实无头 Chrome；加载 FileLane 资产库工作空间 React 组件，使用临时模拟原生桥、四条合成资产，不读取真实素材库，不联系模型服务。此处截图反映实际渲染和鼠标/键盘路径，不代表真实模型效果或搜索质量。

- [1440px 常规宽度](search-1440.png) / [1080px 窄屏](search-1080.png)：默认只保留搜索、以图搜索、筛选；分类和视图切换在第二行。
- [展开专业筛选](advanced-search.png)：模式、AI 状态、结构属性、颜色、比例、评分、排序等。
- [可移除的识别条件、卡片命中依据和降级提示](parsed-filters.png)。这里的 IPC 回应是固定测试数据；真实解析另由 Rust 单测检验。
- [七项交互检查](results.json)。

复测（在项目根目录，已安装项目依赖、Chrome、Python Playwright）：

```powershell
python -B scripts/test-asset-search-browser.py
bun run vitest run src/plugins/feature-public-archive/logic/assetSearch.test.ts src/plugins/feature-public-archive/logic/vaultSearch.hook.test.tsx src/plugins/feature-public-archive/components/ReferenceImageSearch.test.tsx
cargo test --manifest-path src-tauri/Cargo.toml asset_vault::ai::search::tests
```

浏览器脚本自动创建隔离 Vite 临时目录，输出路径在第一行 EVIDENCE，结果写入该目录；不会自动覆盖本次归档。文字搜索发送数据的权限边界另外覆盖了配置加载竞态、输入法确认、远程端点按 Enter 才发出；以图搜索准备图片后仍须明确点击搜索。
