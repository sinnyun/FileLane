# FileLane 架构整合与交付验收（2027-01-02）

基线：b63e620；本轮实现统一插件设置及公共工作区任务入口，完成真实 Windows/独立包与前端联合验收，并提交后续业务迁移规划。本轮没有迁移业务插件，也没有新增全局插件注册中心、任务数据库或新 Worker 协议。

| 项目 | 交付与验证 |
|---|---|
| 1. [真实 Windows 应用](real-app-acceptance.md) | 独立非输入 Win32 desktop，真实 FileLane/Tauri/WebView2 和 IPC；20/20、3 次启动，冷 profile 5.259s、暖 1.906/1.905s；5 工作区 3轮、F2真实重命名、外部文件刷新、前后端宿主各3次停启，正常关闭各次子进程自然归零。独立合成数据，不操作用户当前桌面。 |
| 1. [工作区联动](workspace-integration-acceptance.md) | 实际 Chromium 13/13（模拟 IPC），覆盖完整选区、文件工具、后台规则、取消及 4 工作区；34/34 定向测试。 |
| 2. [统一插件管理](plugin-management-evidence/README.md) | 一个设置主入口，独立身份与状态、来源/能力/关键词筛选，原安装/升级/卸载、安全确认及停用恢复。Headless Chromium 7/7，旧仓库 6/6、ZIP/媒体 9/9。 |
| 3. [公共扩展能力](extension-capability-integration.md) | 现有 TaskPanel 与 WorkspaceContribution 任务插槽；规则、运行、取消和结果在工作区可用，使用完整选区草稿，默认不执行。定向 51/51、Chrome 9/9（模拟 IPC）。 |
| 4. [独立扩展交付](extension-delivery-acceptance.md) | 六个真实扩展包 184/184；Windows 原生集成 5/5，校验、升级失败保留旧 Worker、五类能力、取消、限流、超时与卸载。真实 Worker 测试残留0。 |
| 5. [业务迁移规划](business-plugin-migration-plan.md) | 29前端、11原生、14文件工具及6独立包清单；按输入、输出、所有权、协议、权限、风险、验收和回退整理。不实施迁移。 |

统一前端门禁：`bun run guard:plugins` 98/98；`bun run typecheck` 通过；28 文件定向 Vitest 161/161。各专项并非互斥，禁止相加作为总测试数。唯一 Rust 构建只重新编译 FileLane，独立产物用于原生17项定向测试（headless host7、Cordis3、transfer7）及扩展集成；真实程序性能采样与不同测试层分开记录。并非完整应用全量测试，发布版冷启动、长期大规模数据性能和用户实际环境的外部同步压力仍需专项验证。
