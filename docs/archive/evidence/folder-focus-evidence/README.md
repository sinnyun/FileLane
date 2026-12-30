# 文件夹焦点区：独立验收记录

> **阶段历史证据（保留原始结果）。** 本页测试仅代表当时源码和行为，不是 0.1.3 全部操作规范。现行手势请看 [文档中心](../README.md) 和 [最新原生验收](../ADMIN_WORKBENCH_INTERACTION_ACCEPTANCE.md)。旧图片、数据与命令不覆盖。

- 验收日期：2026-12-28（Windows，原生 Tauri/WebView2）。
- 复现入口：项目根目录运行 `python scripts/test-folder-focus-isolated.py`；要求本机 Bun、Rust、Python Playwright、psutil。隔离端口、应用数据、WebView2、Vite 缓存与合成项目。正常 FileLane 窗口运行时或已有 Rust 构建时跳过，不终止其他进程。
- 类型检查通过：`bun run typecheck`。
- 8 个直接相关的 Vitest 文件，55 个测试全部通过；不执行全量测试。文件：folder-focus-runtime、node-lock-and-drag、canvas-file-drag、file-tools、architecture-guard、cordis-guard、cordis-runtime、plugin-config-native。

## 已在真实独立 Tauri 窗口验证

1. v1 项目正常加载。合成 first.txt 已有手动标记，归入「修改中」；second.txt 在普通列表。
2. 关闭焦点区插件，两个文件均且仅在普通列表出现；再次开启，恢复第一文件原有标记。
3. 热开关不重新挂载该画布节点，且开关前后实际 viewport CSS 变换均为 `matrix(1.21429, 0, 0, 1.21429, 12.7143, 115.429)`。
4. 真实鼠标拖入第二文件、完成修改移回普通列表、收起/再展开均通过。
5. 关闭插件后重新加载前端、重新从原生 Rust IPC 读取独立配置，仍为禁用；另从独立配置文件确认 `frontend.feature-folder-focus.enabled: false`。这是同一原生进程内重建前端，并非完整进程重启或系统重启，不声称验证了后两者。
6. 两个合成文件原始 SHA-256 前后一致，没有修改或移动文件。

定向自动测试额外覆盖：旧数据、项目切换、跨文件夹禁止误标、拖动中卸载不采纳旧目标、正常画布引用与焦点区拖出、普通卡片交互、旧自动尺寸不受插件开关影响、开关不会重新请求目录第一页，以及原生无参插件偏好读取的请求格式。以上项目中非真机动作不冒充真机验收。

## 截图（均为独立合成项目）

- `1-on.png`：原有标记分栏。
- `2-off.png`：插件关闭，普通列表。
- `3-restored.png`：恢复插件，旧标记恢复。
- `4-reloaded-disabled.png`：禁用后重新加载前端，原生配置读回。
