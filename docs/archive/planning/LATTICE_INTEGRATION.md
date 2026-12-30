# FileLane — Lattice 空间画布功能与架构说明

> **历史资料（对应原方案/当时阶段，不是现行功能清单）。** 已按 0.1.3 归类至 [历史索引](history/README.md)，原始过程和验收结论保留。旧轨道/泳道已归档；当前实际功能、界面与代码以 [现行文档中心](README.md)、[功能手册](CURRENT_FEATURES.md) 和 [架构索引](ARCHITECTURE_CURRENT.md) 为准。

本文档记录 FileLane 对标 `stitch_canvas_file_explorer` 原型已落地的全部空间文件浏览器能力、组件边界与交互规范。

---

## 一、核心概念区分：文件夹（FolderNode）vs 画布泳道框架层（CanvasSwimlaneLayer）

| 概念 | 渲染组件 | 用途与特征 |
| :--- | :--- | :--- |
| **文件夹容器 (`FolderNode`)** | `src/plugins/workspace-reactflow/components/nodes/FolderNode.tsx` | 承载真实目录与嵌套子目录。支持 **6 种视图**（`网格 / 自由 / 堆叠 / 列表 / 等高 / 瀑布`）、文件与子文件夹分区及原地递归展开、比例化主资产大画幅、悬浮速览、堆叠旁展、折叠/展开与拖出创建独立引用卡。 |
| **画布泳道框架层 (`CanvasSwimlaneLayer`)** | `src/plugins/workspace-reactflow/components/CanvasSwimlaneLayer.tsx` | 独立于节点系统之外的画布背景泳道框架层（通过 `<ViewportPortal>` 渲染在节点与连线背后，不作为 `CanvasItem` 节点存在）。采用连续顶栏 + 细虚线泳道分隔 + 低饱和交替列带设计，支持单/双列切换、泳道聚焦、泳道内新建文件、拖拽跨泳道自动更新 `metadata.stage` 与磁吸约束。 |

> **统一术语**：右键菜单「**按轨道排列**」以 **垂直列（`orientation: 'vertical'`）** 自左向右排布固定 6 条轨道，与检查器「**所属轨道 (`stage`)**」及画布「**6 阶段轨道**」视图共享同一套 `metadata.stage` 字段：
> `00 默认空白` → `01 设计主题` → `02 延展设计` → `03 制作文件` → `04 下单文件` → `05 归档打包`。

---

## 二、已落地的 Lattice 组件与交互

### 1. 专用画布节点卡片（均继承 `BaseCanvasNode`）
- **版本堆叠卡 (`VersionStackCard`)**：三层纵向层叠动效 + 版本计数 + 当前版本标签，点击唤起共用 `QuickPeekPopover` 切换封面版本。
- **色板卡 (`ColorSwatchCard`)**：2×2 项目色板网格，展示 HEX 色号并支持点击复制。
- **音频播放条卡 (`AudioPlayerCard`)**：内联播放/暂停按钮、进度波形条与时长显示（有 `displayUrl` 时真实播放，否则模拟试听进度）。
- **折角可编辑文档卡 (`NoteNode`)**：右上角折角造型，常驻 `编辑`/`完成` 切换与双击编辑、`Ctrl+Enter` 保存、字数与保存状态提示。
- **独立引用卡 (`IndependentRefCard`)**：从文件夹、`QuickPeekPopover` 或 `SideExpandFrame` 拖出/钉出时保留原文件夹内文件不动，在画布生成带「引用」徽标的精简引用节点并自动建立 `reference` 连线。
- **固定格式色标**：右上角统一色标（`PSD / PNG / JPG / DWG / PDF / MD / ZIP / ASE / WAV / MP3` 等）。

### 2. 共用浮层与导航体验
- **聚焦模式（Focus Mode）**：点击文件夹或轨道「聚焦」后平滑缩放目标容器，其余节点/轨道自动缩小并降低透明度退后；支持 `Esc` 退出；从聚焦文件夹拖出文件自动退出聚焦并恢复全局画布。
- **共用悬浮展开面板 (`QuickPeekPopover`)**：统一收口「**文件夹速览**」与「**版本封面切换**」两类弹窗，支持 `200ms` 入场 / `140ms` 退场动效与一键钉出引用卡。
- **堆叠旁展独立文件夹框 (`SideExpandFrame`)**：在文件夹点击「旁展」或于 `堆叠` 视图点击卡片，在画布右侧展开独立浏览框。
- **无框大图预览 (`LightboxModal`)**：双击图片或从速览面板点击即可放大预览。
- **6 阶段画布轨道 (`TrackNode`)**：直接显示在 React Flow 画布底层（非独立面板），按阶段竖列排布全部真实画布节点与连线，支持单/双列切换、轨道聚焦、轨道内新建文件、拖拽移入自动同步 `metadata.stage` 与 `轨道约束` 磁吸对齐。
- **拖拽移入高亮**：拖动节点悬停在目标文件夹上方时呈现柔和蓝晕高亮反馈。

### 3. 桌面壳层与左下角控制条
- **左侧本地目录树 (`FolderTreeSidebar`)**：嵌套文件夹展开/折叠、计数、点击定位选中（自动过滤轨道容器），底部附格式色标图例。
- **多工作区标签栏 & 面包屑路径栏 (`AppShell`)**：支持多画布 Tab 切换与新建、顶部右侧路径面包屑。
- **画布左下角快捷控制条**：`关联线` 显隐开关、`轨道约束` 磁吸开关、`6 阶段轨道` 视图切换。
- **无边框轻投影主题预设 (`ui-theme`)**：`lattice-light`（晨曦）与 `lattice-dark`（深空）已配合 `80ms / 200ms / 140ms` 动效 Token 与 `soft-shadow` 投影层级。

---

## 三、验证方式

```bash
bun run typecheck && bun run lint && bun run test:web && bun run build
```
