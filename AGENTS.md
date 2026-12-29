# FileLane 开发约定

结构探索使用已安装的 codebase-memory 技能。修改工作空间或界面前先读 [工作空间契约](docs/workspace-architecture.md) 和 [架构索引](docs/ARCHITECTURE_CURRENT.md)。

- 浏览、项目和项目库统一使用 WorkspaceScope 与 WorkspaceFrame。扩展工具栏、左右栏、状态栏和工作空间弹窗使用 ctx.ui.registerWorkspaceContribution，交给 ctx.effect 清理。已有画布专用接口继续使用。不要为新功能复制一份工作空间外壳、侧栏开关、拖动分隔条或全局弹窗宿主。
- 界面图标只从 @shared/icons 按名导入。缺少的图标在 src/shared/icons.ts 中按 Kubai 现有目录补齐。不要引入其它图标包、手绘控件 SVG、字符或 emoji 图标。纯图标按钮提供可访问名称。保持线性、填充、双色、分层彩色四种风格可切换。
- 改动后执行 bun run guard:plugins、bun run typecheck 和相关 Vitest 测试。修改布局或图标时验证三个工作空间和设置预览。新增边界情况应补测试，避免通过放宽守卫绕开共享实现。
