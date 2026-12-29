# 物料轨道看板归档

此目录位于 Vite 自动发现范围之外。归档插件默认关闭，不出现在当前插件管理中。

## 内容

- feature-material-tracks 包含 Cordis 入口、显示状态、工具栏、右键菜单、画布世界图层、阶段分组、缩略图、浮动物料详情、卡片操作及样式。
- material-tracks.test.ts.disabled 保存 4 个专项测试，避免 Vitest 收集归档代码。
- 依赖 FileLane 的 Cordis 宿主、画布、桥接和项目智能服务。血缘面板为可选服务。分组辅助函数和服务契约为归档时的快照。归档不含用户项目或分析数据。

## 恢复验证

1. 将本目录下的 feature-material-tracks 复制到 src/plugins/feature-material-tracks。保留目录结构，避免覆盖同名新实现。
2. 将 material-tracks.test.ts.disabled 复制为 src/plugins/__tests__/material-tracks.test.ts。
3. 在项目根目录执行 bun run test:web material-tracks.test 和 bun run build。已在移出前验证这两条命令。
4. 启用项目智能插件和物料轨道看板插件。打开项目并开启智能分析后，从工具栏或画布右键菜单打开物料看板。停用项目智能服务会使看板等待，服务恢复后自动重新注册。

## 边界

本次提取的是依赖画布世界坐标的旧版功能，通过 registerCanvasOverlay 注册。它与画布并存，使用宿主通用拖放和视口恢复接口。原先在 React Flow 内针对看板单独隐藏泳道控制、折叠图例的分支已移除，恢复插件不会重新引入这些分支。阶段泳道与容器按轨道排列已另行[归档](../canvas-tracks/README.md)。版本预览、物料分析及侧栏详情保留。没有清理项目文件、分析快照或用户偏好。
