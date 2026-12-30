# React Flow 生态增强集成说明

> **历史资料（对应原方案/当时阶段，不是现行功能清单）。** 已按 0.1.3 归类至 [历史索引](history/README.md)，原始过程和验收结论保留。旧轨道/泳道已归档；当前实际功能、界面与代码以 [现行文档中心](README.md)、[功能手册](CURRENT_FEATURES.md) 和 [架构索引](ARCHITECTURE_CURRENT.md) 为准。

FileLane 严格遵循「微内核 + 插件」分层：纯算法能力挂在 `feature-*` 逻辑插件层（只读写内核的 `CanvasItem / CanvasRelation` 抽象图元），React Flow 渲染增强全部收口在 `workspace-reactflow` 插件内。因此即使未来把渲染层替换为 PixiJS，布局、撤销重做、复制粘贴、端口校验规则、血缘遍历仍然 100% 有效。

## 一、已接入的库与落点

| 来源库 | 协议 | 落点 | 接入方式 | 带来的能力 |
| --- | --- | --- | --- | --- |
| `@realflow/core` 0.2.1 | MIT | `feature-flow-assist` / `feature-auto-layout` / `workspace-reactflow` | 无头调用，不依赖 React | ① 事务级剪贴板（`FlowStore.copy/paste`，重生成 ID 并保留内部连线）；② 对齐辅助线 `computeGuides`；③ 五种自动布局 `layered/tree/force/radial/grid`；④ 正交避障连线路由 `routeOrthogonal`（Hanan 网格 A*）；⑤ 环检测 `wouldCreateCycle` |
| `zundo` 2.3.0 | MIT | `core/services/state.service.ts` | Zustand `temporal` 中间件包裹内核 Store | 多步 `Ctrl+Z / Ctrl+Y` 撤销重做，只记录 `items + relations` 快照；`commitGraph()` 把一次批量变更合并为单个历史条目 |
| `elkjs` 0.12.2 | EPL-2.0 | `feature-auto-layout` | 动态 `import('elkjs/lib/elk.bundled.js')` | 嵌套容器（`group/folder` 内缩略图）独立排版，外部端口连线自动排布，容器自动撑开尺寸 |
| `d3-hierarchy` 3.1.3 | ISC | `feature-auto-layout` | `hierarchy` + `tree()` + 自定义 `separation` | 可变尺寸节点的 Reingold–Tilford 整齐树布局，支持 LR/RL/TB/BT |
| `entitree-flex` 0.4.1 | GPL-3.0（注意：npm 元数据未声明，README 为 GPL-3.0） | `feature-auto-layout` | `layoutFromMap` | 多父级 / 侧节点（spouses）的灵活树布局，适配版本衍生树 |
| `react-flow-auto-layout` 0.2.0 + `dagre` 0.8.5 | MIT | `feature-auto-layout` | 纯函数 `layout(nodes, edges, { sizeOf })` | 可变尺寸卡片的 dagre 布局：真实包围盒居中、直线链路段拉直、扇出不乱序 |
| `@integratorivan/react-flow-smart-edge` 2.0.1 | MIT | `workspace-reactflow` | 自定义 edge 类型 `smart` / `smartStep` | A* 寻路避开缩略图卡片的贝塞尔 / 折线连线 |
| `@xyflow/react` 内置能力 | MIT | `workspace-reactflow` / `core/shell` | `NodeToolbar` / `EdgeLabelRenderer` / `ViewportPortal` | 节点悬浮操作条、连线上 `+` 快速插入节点与 `×` 删除、辅助线视口层 |

> 关于 `@liangfaan/reactflow-swimlane`：经核查其 npm 包依赖旧版 `reactflow@11` + `@mui/material@5`，与项目的 React 19 / `@xyflow/react@13` 不兼容，因此没有直接引入；泳道能力以零依赖方式实现在 `feature-folder-container/logic/swimlane.ts`（见下）。
> 关于 `flow-lineage`：不存在可安装的 npm 包；血缘高亮以零依赖图遍历实现在 `feature-lineage-tracker`。
> 关于 React Flow UI（ui.reactflow.dev，shadcn 源码拷贝模式）：已接入 Tailwind CSS v4（`@tailwindcss/vite` + `ui-theme` 主题插件），并在 `workspace-reactflow/components/rf-ui/` 中正式引入 React Flow UI 的 `BaseNode`、`BaseHandle`、`LabeledHandle` 和 `DatabaseSchemaNode`（`DatabaseSchemaNodeHeader` / `DatabaseSchemaNodeBody` / `DatabaseSchemaTableRow` / `DatabaseSchemaTableCell`），用于渲染 `feature-file-relation-card` 的字段级端口卡片。

## 二、从开源项目 / 生态借鉴的交互（已实现）

- **Dify（helper lines / 剪贴板引擎 / 循环迭代容器）**
  - 拖动辅助线 + 磁吸：`workspace-reactflow` 在拖动时调用 `ctx.assist.computeGuides()`，用 `<ViewportPortal>` 渲染吸附线。
  - 剪贴板引擎：`feature-flow-assist` 监听 `Ctrl/Cmd+C/V/D/A` 与 `Ctrl/Cmd+Z`、`Ctrl/Cmd+Shift+Z`、`Ctrl+Y`；跨区域粘贴自动重生成 ID、保留内部连线拓扑、整体只占一步撤销。
  - 容器吸附（Auto-expand Parent）：拖拽松手时检测节点中心落在哪个 `group/folder` 内，通过 `intent:reparent-items` 更新 `parentGroupId`。
- **Sim Studio / Flowise（节点卡片 UI）**
  - `NodeToolbar` 悬浮快捷操作条（Duplicate / Delete / Expand Archive）。
  - 端口按类型着色（image/file/note/folder/archive），带可用关系类型提示。
  - 连线中间 `+` 号快速插入新节点（`intent:insert-on-relation` 把 `A→B` 替换为 `A→新节点→B`）。
- **Overflow UI 风格**
  - 画布右键菜单（`UIService.registerContextMenuItem` + `openContextMenu`），连线选中后悬浮操作条，节点类型徽章与关系图例。
- **数据血缘 / 版本树（Data Lineage / Provenance Graph）**
  - `feature-lineage-tracker`：选中任意节点后 BFS 向上游（Source Lineage）和下游（Target Lineage）遍历 `CanvasRelation`，发布 `lineage:changed`（每个节点的 `selected/source/target/dimmed` 角色与透明度），画布据此弱化无关节点、高亮整条演变链，顶部显示 `LINEAGE` 统计条。
- **泳道（Swimlanes）与可折叠子流（Collapsible Sub-flows）**
  - `feature-folder-container`：
    - 折叠：`collapsed` 写入 `group/folder` 的 `metadata`（可撤销），隐藏所有后代并统计数量；跨边界连线通过 `computeProxiedRelations` 自动代理到折叠容器边缘，内部连线随端点一起隐藏。
    - 泳道：`computeSwimlaneLayout` 按 `metadata.stage`（可配置 `laneKey`）生成 `swimlane:<key>` 轨道容器并排列成员，支持横向/纵向；通过 `intent:apply-swimlanes` 或右键 `Arrange as Swimlanes` 触发。
- **ER 图 / Database Schema Node 式字段级连线**
  - `feature-file-relation-card`：把文件的 `metadata.layers / tags / refs / export` 渲染成结构化行，每行左右各一个带标签端口（如 `layer-out → layer`、`ref-out → in`）；注册内核连接校验器，拒绝不兼容字段级连线（如 `layer → tag`），兼容的写入 `CanvasRelation.sourceHandle / targetHandle`。

## 三、插件清单

| 插件 | 类别 | 职责 |
| --- | --- | --- |
| `workspace-reactflow` | workspace | React Flow 画布：辅助线、智能/正交连线、连线插入/删除、节点工具条、端口着色、容器吸附、折叠容器隐藏与连线代理、血缘弱化、`intent:fit-view`、连接被拒提示 |
| `feature-flow-assist` | feature | 撤销/重做快捷键、剪贴板复制粘贴、按关系类型的端口校验（重复/自环/类型/环检测）、对齐辅助线提供者、右键菜单项 |
| `feature-auto-layout` | feature | 9 种自动布局（layered/tree/force/grid/radial/dagre/elk/d3-tree/entitree）+ 工具栏/右键入口，一次 `commitGraph` 写入，可一步撤销 |
| `feature-lineage-tracker` | feature | 血缘/版本追踪：上下游遍历、`lineage:changed` 高亮发布、`LINEAGE` 统计浮层 |
| `feature-folder-container` | feature | 可折叠文件夹容器（隐藏后代 + 连线代理 + 边界）、泳道布局、折叠浮层、右键折叠/泳道入口 |
| `feature-file-relation-card` | feature | 文件 schema 卡片（结构化字段行 + 字段级端口）、端口类型校验、`File Schema Card` 侧栏面板、Schema 模式切换 |
| `feature-lod-scheduler` | feature | R-tree 视口剔除、缩放感知 LOD 调度、LRU 缓存池 |
| `feature-photowall` | feature | 目录导入流式落图、Omni 搜索、网格/瀑布流布局、压缩包展开 |
| `feature-layer-gizmo` | feature | 选框、四角缩放、多选对齐 |
| `ui-inspector` | ui | 属性面板 |
| `ui-quicklook` | ui | Space 快速预览 |
| `ui-theme` | ui | Tailwind CSS 主题配置插件（Obsidian Dark / Slate Light / Midnight Indigo / Nordic Forest 预设、强调色、圆角与语义 CSS 变量） |

## 四、内核新增扩展点（`src/core`）

- `StateService.temporal`（zundo）+ `undo() / redo() / getHistoryState()`，发出 `canvas:history-changed`。
- `StateService.commitGraph({ upserts?, patches?, deletes?, relations? })`：一次事务提交，自动合并为单个撤销条目。
- `StateService.registerConnectionValidator()` / `setConnectionValidator()`：多个插件可叠加校验器（按 token 追踪，规避 Cordis 代理导致的同一性比较失效）。
- 新意图事件：`intent:add-items`、`intent:update-items`、`intent:set-relations`、`intent:remove-relations`、`intent:reparent-items`、`intent:insert-on-relation`、`intent:duplicate-items`、`intent:fit-view`、`intent:toggle-folder-collapse`、`intent:set-folder-collapse`、`intent:apply-swimlanes`；新事件 `canvas:history-changed`、`canvas:connection-rejected`、`lineage:changed`、`folder-container:changed`。
- `CanvasRelation` 增加可选 `sourceHandle / targetHandle`（TS 与 Rust `domain.rs` 同步，serde 缺省兼容旧文档）。
- `AssistService`（`ctx.assist`）：渲染层无关的辅助能力注册表（当前承载对齐辅助线算法）。
- `UIService` 新增 `registerContextMenuItem` 完整渲染 + `openContextMenu / closeContextMenu`；AppShell 新增 Undo/Redo 按钮与右键菜单组件 `ContextMenu`。
- `feature-folder-container` 暴露 `ctx.get('folderContainer')` 服务、`feature-file-relation-card` 暴露 `ctx.get('fileRelationCard')` 服务供 `workspace-reactflow` 渲染层读取（不跨插件 import）。
