# FileLane 现行架构与代码索引

工作空间布局和图标扩展以[工作空间与图标契约](workspace-architecture.md)为准。所有功能围绕现有 Cordis 双端微内核、共享文件能力及单 React Flow 画布扩展。

## 1. 宿主、插件与边界

| 层 | 代码入口 | 责任 |
| --- | --- | --- |
| 前端内核 | [src/core/kernel](../src/core/kernel/) · [插件发现](../src/plugins/registry.ts) | Cordis 生命周期、服务与事件、可选插件启停，无直接跨插件导入 |
| 前端壳 | [App](../src/App.tsx) · [WorkspaceScope](../src/core/shell/WorkspaceScope.tsx) · [WorkspaceFrame](../src/core/shell/WorkspaceFrame.tsx) | 工作空间切换与保活、扩展作用域、共享布局与全局弹窗 |
| 项目视图 | [AppShell](../src/core/shell/AppShell.tsx) · [服务](../src/core/services/) | 项目状态、保存、任务与画布引擎 |
| 工作室 | [StudioWorkspace](../src/core/shell/StudioWorkspace.tsx) · [StudioPanel](../src/core/shell/StudioPanel.tsx) | 按插件注册显示模板建项、审阅合 PDF 和下单整理分页，复用项目画布状态与现有工具内容 |
| 图标与外观 | [Kubai 图标表](../src/shared/icons.ts) · [主题提供器](../src/shared/iconTheme.ts) · [外观插件](../src/plugins/ui-theme/) | 统一图标来源、样式切换、设置备份和还原 |
| 浏览核心 | [browser-workspace](../src/core/browser-workspace/) · [file-browser](../src/core/file-browser/) · [file-tools](../src/core/file-tools/) | 共享真实文件浏览组件、目录导航、选择、文件操作、系统菜单 |
| 后端宿主 | [main.rs](../src-tauri/src/main.rs) · [lib.rs](../src-tauri/src/lib.rs) · [kernel.rs](../src-tauri/src/core/kernel.rs) | CLI 辅助入口和 Tauri 生命周期、后端插件、异步桥接及退出清理 |
| IPC/类型 | [前端协议](../src/shared/protocol.ts) · [Rust 协议](../src-tauri/src/shared/protocol.rs) | 所有宿主命令经唯一 `ipc_invoke` 到 BridgeRegistry；事件用 `ipc:push`，保持双端合同对齐 |
| 后端插件 | [src-tauri/src/plugins](../src-tauri/src/plugins/) · [Cargo features](../src-tauri/Cargo.toml) | 文件索引、监听、缩略、压缩包、项目智能、项目库；可按 feature 编译 |

`bun run guard:plugins` 运行[通用架构守卫](../src/core/__tests__/architecture-guard.test.ts)、[前端 Cordis 守卫](../src/core/__tests__/cordis-guard.test.ts)、[原生插件源码守卫](../src/core/__tests__/cordis-native-guard.test.ts)、[内核运行时测试](../src/core/__tests__/cordis-runtime.test.ts)和[扩展子作用域测试](../src/plugins/feature-extension-host/logic/service.test.ts)。不要为局部功能绕过 `BridgeService`、直接导入其它插件/React Flow 或新增平行宿主。共享纯数据和接口位于 [src/shared](../src/shared/)；跨插件入口使用 Cordis 可选服务/事件。Windows Shell/COM 路径走既有 Win32 转换边界。

本轮插件审计基线为 v0.1.17 的 59c8ee1 及当前工作区变更；这是**插件架构审计**，不表示本索引所列每项业务都重新做过发布验收。
- [统一插件架构规格](plugin-architecture.md)：一个能力入口，多种交付与运行方式；区分目标约束与今天的实现。
- [前端与工作区审计](architecture/frontend-audit.md) / [原生与扩展宿主审计](architecture/native-audit.md)：代码所有者、复用点、实际缺口与检查证据。
- [公共扩展能力与工作区任务接入](architecture/extension-capability-integration.md)：共享文件工具、媒体、检查器与任务入口；后台规则从设置移到原生规则驱动的任务面板。
- [七阶段改造与验收计划](architecture/roadmap.md)：先处理配置、事件与清理，再扩展能力，**不迁移具体业务**。[旧业务试点](tracedraw/extension-pilot.md)仅保留备查。
- [业务插件能力迁移规划（历史决策）](architecture/business-plugin-migration-plan.md) / [第 5 项实施与验收](architecture/business-plugin-migration-implementation.md)：29 个内置前端、11 个原生工厂逐项评估；已完成共享入口、独立专业格式报告、可选模板结构扫描与内置 PDF 安全边界，保留领域数据、原生快路径及高风险旧实施。
- [业务插件全面实机验收](architecture/business-real-app-acceptance.md) / [独立审计矩阵](architecture/business-real-app-audit.md)：真实 Windows/Tauri 113/113，9包25项声明能力，含三项实际界面缺陷修复及正常退出验证。

## 2. 实际功能 → 代码位置

### 浏览、文件工具与局部交互

| 能力 | 当前主要代码 |
| --- | --- |
| 标签、窗格、设置和共享入口 | [BrowserWorkspace](../src/core/browser-workspace/components/BrowserWorkspace.tsx) · [BrowserPane](../src/core/browser-workspace/components/BrowserPane.tsx) · [store.ts](../src/core/browser-workspace/logic/store.ts) · [tabSettings.ts](../src/core/browser-workspace/logic/tabSettings.ts) |
| 文件视图及动态文件名省略 | [FileBrowserView](../src/core/file-browser/components/FileBrowserView.tsx) · [MiddleEllipsis](../src/shared/MiddleEllipsis.tsx) · [middleEllipsisText](../src/shared/middleEllipsisText.ts) |
| 矩形选择 | [marqueeSelection.ts](../src/shared/marqueeSelection.ts) · [useBrowserMarquee](../src/core/file-browser/components/useBrowserMarquee.ts) · [folderBlankDrag.ts](../src/plugins/workspace-reactflow/components/folderBlankDrag.ts) · [useFolderGrid.ts](../src/plugins/workspace-reactflow/components/useFolderGrid.ts) |
| 文件菜单、剪贴板、确认与传输 | [FileContextMenu](../src/core/file-tools/FileContextMenu.tsx) · [FileOperations](../src/core/file-tools/FileOperations.tsx) · [useFileOperations](../src/core/file-tools/useFileOperations.ts) · [后端 transfer](../src-tauri/src/core/transfer.rs) · [shell_menu](../src-tauri/src/core/shell_menu.rs) · [file_tools](../src-tauri/src/core/file_tools.rs) |
| 原生拖放和路径类型 | [diskEntry](../src/shared/diskEntry.ts) · [file_drag.rs](../src-tauri/src/core/file_drag.rs) · [Windows 拖入](../src-tauri/src/core/file_drop.rs) · [工作空间拖入分发](../src/core/file-tools/externalDrop.ts) · [canvasFileRequest](../src/core/shell/canvasFileRequest.ts) |

### 单一画布、真实文件夹与关系

| 能力 | 当前主要代码 |
| --- | --- |
| React Flow 与基础文件夹节点 | [workspace-reactflow](../src/plugins/workspace-reactflow/) · [ReactFlowWorkspace](../src/plugins/workspace-reactflow/components/ReactFlowWorkspace.tsx) · [FolderNode](../src/plugins/workspace-reactflow/components/nodes/FolderNode.tsx) · [BaseCanvasNode](../src/plugins/workspace-reactflow/components/nodes/BaseCanvasNode.tsx) |
| 自动布局、交互模式、连线与变换工具 | [feature-auto-layout](../src/plugins/feature-auto-layout/) · [feature-canvas-profile](../src/plugins/feature-canvas-profile/) · [feature-flow-assist](../src/plugins/feature-flow-assist/) · [feature-folder-container](../src/plugins/feature-folder-container/) · [feature-layer-gizmo](../src/plugins/feature-layer-gizmo/) |
| 主工作台 Cordis 服务、几何和显示层 | [feature-folder-workbench](../src/plugins/feature-folder-workbench/) · [共享合同](../src/shared/folderWorkbench.ts) · [controller](../src/plugins/feature-folder-workbench/logic/controller.ts) · [layoutModel](../src/plugins/feature-folder-workbench/logic/layoutModel.ts) · [layout](../src/plugins/feature-folder-workbench/logic/layout.ts) · [WorkbenchLayer](../src/plugins/feature-folder-workbench/components/WorkbenchLayer.tsx) |
| 子目录展开、外框与保存 | [adjacentGeometry](../src/plugins/feature-folder-workbench/logic/adjacentGeometry.ts) · [expansionClearance](../src/plugins/feature-folder-workbench/logic/expansionClearance.ts) · [proportionalResize](../src/plugins/feature-folder-workbench/logic/proportionalResize.ts) · [layoutPersistence](../src/plugins/feature-folder-workbench/logic/layoutPersistence.ts) |
| 文件夹来源、身份与网格行为 | [sourcePaths](../src/plugins/feature-folder-workbench/logic/sourcePaths.ts) · [sourcePathHistory](../src/plugins/feature-folder-workbench/logic/sourcePathHistory.ts) · [folderGrid](../src/plugins/workspace-reactflow/logic/folderGrid.ts) · [folderGridSize](../src/plugins/workspace-reactflow/logic/folderGridSize.ts) · [folderWheelRouting](../src/plugins/workspace-reactflow/components/folderWheelRouting.ts) |
| 手动焦点区（可关闭） | [feature-folder-focus](../src/plugins/feature-folder-focus/) · [folderPane 共享合同](../src/shared/folderPane.ts) · [WorkingPane](../src/plugins/feature-folder-focus/components/WorkingPane.tsx) · [workingFiles](../src/plugins/feature-folder-focus/logic/workingFiles.ts) |
| 聚焦真实浏览和反向入口 | [FolderBrowserOverlay](../src/plugins/workspace-reactflow/components/FolderBrowserOverlay.tsx) · [FocusedFolderBrowser](../src/core/browser-workspace/components/FocusedFolderBrowser.tsx) · [folderBrowserFocus](../src/plugins/workspace-reactflow/logic/folderBrowserFocus.ts) · [FolderBrowserToolbarAction](../src/plugins/workspace-reactflow/components/nodes/FolderBrowserToolbarAction.tsx) |
| 浏览引用、外联标记、版本显示 | [folderReference](../src/core/shell/folderReference.ts) · [folderReferenceMarker](../src/plugins/workspace-reactflow/logic/folderReferenceMarker.ts) · [folderVersionDisplay](../src/plugins/workspace-reactflow/logic/folderVersionDisplay.ts) · [VersionFrameGrid](../src/plugins/workspace-reactflow/components/nodes/VersionFrameGrid.tsx) |
| 关系、血缘、线型和高亮偏好 | [feature-lineage-tracker](../src/plugins/feature-lineage-tracker/) · [WorkbenchRelations](../src/plugins/feature-lineage-tracker/components/WorkbenchRelations.tsx) · [canvasEdgeAppearance](../src/core/services/canvasEdgeAppearance.ts) · [edgeAppearanceGeometry](../src/plugins/workspace-reactflow/logic/edgeAppearanceGeometry.ts) · [selectionHighlightPreference](../src/core/services/selectionHighlightPreference.ts) |
| 智能分析、搜索、照片墙与缩略图 | [feature-project-intelligence](../src/plugins/feature-project-intelligence/) · [project_intelligence](../src-tauri/src/plugins/project_intelligence/) · [feature-photowall](../src/plugins/feature-photowall/) · [thumb_generator](../src-tauri/src/plugins/thumb_generator/) |
| 视口与性能、可选扩展 | [feature-lod-scheduler](../src/plugins/feature-lod-scheduler/) · [P6 混合渲染机制](archive/performance/CANVAS_P6_HYBRID_INTEGRATION.md) · [feature-branch](../src/plugins/feature-branch/) · [feature-file-relation-card](../src/plugins/feature-file-relation-card/) |

主工作台只管理同一画布中的保留矩形、分区/层次和几何；持久化适配不新建文件节点存储。聚焦浮层使用真实共享浏览核心，不复制另一套目录树、菜单或文件操作实现。物料和版本分析不是已经归档的轨道控件。

### 系统预览、权限、归档和设置

| 能力 | 当前主要代码 |
| --- | --- |
| 系统 QuickLook | [quickLook 服务](../src/core/services/quickLook.ts) · [ui-quicklook](../src/plugins/ui-quicklook/) · [hotkey](../src/plugins/ui-quicklook/logic/hotkey.ts) · [system_quicklook.rs](../src-tauri/src/core/system_quicklook.rs) · [system_quicklook_windows.rs](../src-tauri/src/core/system_quicklook_windows.rs) |
| 普通内置预览 | [QuickLookWindow](../src/core/shell/QuickLookWindow.tsx) · [LightboxModal](../src/plugins/ui-quicklook/components/LightboxModal.tsx) · [项目库浏览](../src/plugins/workspace-library/components/LibraryWorkspace.tsx) |
| 应用管理员启动 | [AdminModeSettings](../src/plugins/ui-settings/components/AdminModeSettings.tsx) · [admin_mode.rs](../src-tauri/src/core/admin_mode.rs) · [admin_mode_windows.rs](../src-tauri/src/core/admin_mode_windows.rs) |
| 项目库、任务与归档状态 | [workspace-library](../src/plugins/workspace-library/) · [ArchivePanel](../src/plugins/workspace-library/components/ArchivePanel.tsx) · [lockEvidence](../src/plugins/workspace-library/logic/lockEvidence.ts) · [后端 project_library](../src-tauri/src/plugins/project_library/) · [archive](../src-tauri/src/plugins/project_library/archive/) |
| 归档权限与路径边界 | [fs_walk](../src-tauri/src/core/fs_walk.rs) · [lock](../src-tauri/src/plugins/project_library/archive/lock.rs) · [lock_acl](../src-tauri/src/plugins/project_library/archive/lock_acl.rs) · [lock_paths](../src-tauri/src/plugins/project_library/archive/lock_paths.rs) · [独立恢复](../src-tauri/src/plugins/project_library/archive/unlock_export.rs) |
| 动态设置、偏好与备份 | [Settings](../src/plugins/ui-settings/components/Settings.tsx) · [preference](../src/core/services/preference.ts) · [filePreferences](../src/core/services/filePreferences.ts) · [backup](../src/plugins/ui-settings/logic/backup.ts) · [plugin-settings](archive/specs/plugin-settings.md) |
| UI 主题、通用界面与 Web 调试 | [ui-theme](../src/plugins/ui-theme/) · [ui-dialogs](../src/plugins/ui-dialogs/) · [ui-inspector](../src/plugins/ui-inspector/) · [ui-updater](../src/plugins/ui-updater/) · [feature-web-host-bridge](../src/plugins/feature-web-host-bridge/) |
| 外部工具托管与 TraceDraw MCP | [managed_tools.rs](../src-tauri/src/core/managed_tools.rs) · [tracedraw_bridge](../src-tauri/src/plugins/tracedraw_bridge/) · [feature-tracedraw](../src/plugins/feature-tracedraw/) |
| 资产库 AI 索引 | [配置与使用](asset-vault-ai.md) · [任务、模型和检索](../src-tauri/src/plugins/asset_vault/ai/) · [检索评估](vault-search-evaluation.md) |
| 资产库与快捷资产库 | [工作空间](../src/plugins/feature-public-archive/components/ArchiveWorkspace.tsx) · [悬浮面板](../src/plugins/feature-public-archive/components/PublicArchivePanel.tsx) · [资料库和筛选](../src/plugins/feature-public-archive/logic/archiveBrowser.ts) · [存储和迁移](../src-tauri/src/core/public_archive/storage.rs) |
| 模板建项、审阅合PDF与下单整理 | [public_archive.rs](../src-tauri/src/core/public_archive.rs) · [publicArchiveNode](../src/shared/publicArchiveNode.ts) · [feature-public-archive](../src/plugins/feature-public-archive/) · [feature-project-scaffold](../src/plugins/feature-project-scaffold/) · [review_pdf](../src-tauri/src/plugins/review_pdf/) · [feature-review-deck](../src/plugins/feature-review-deck/) · [order_pack](../src-tauri/src/plugins/order_pack/) · [feature-order-pack](../src/plugins/feature-order-pack/) |
| 构建、发布和更新 | [package.json](../package.json) · [Cargo.toml](../src-tauri/Cargo.toml) · [tauri.conf.json](../src-tauri/tauri.conf.json) · [release.ps1](../release.ps1) · [release workflow](../.github/workflows/release.yml) |

## 3. 数据与安全边界

| 状态 | 存储与含义 |
| --- | --- |
| 项目画布 | `<root>/.filelane/project.json`，入口 [projectStore.ts](../src/core/shell/projectStore.ts)；`WorkspaceDocument` 中节点、连线/关系、镜头、扩展按项目保存 |
| 工作台与节点选项 | `extensions["feature-folder-workbench"]` 保存工作台布局及引用；节点 metadata 保存独立网格大小、工作焦点、版本显示、外联标记等；不是目录实际归属 |
| 智能分析 | `<root>/.filelane/intelligence-snapshot.json` 等分析结果；支持真实识别关系及用户覆盖，非轨道视图数据 |
| 资产库 | 每库一个目录，SQLite 管理索引和托管条目。打开旧库时自动导入 `public-archive.json`。 |
| 项目库单项目 | `.filelane/archive.json`、`.filelane/meta.json`、缩略和归档分卷等；兼容读取旧 `.folio-meta` 而不自动改其原始清单；库索引/标注/会话按既有本机存储机制 |
| 应用偏好 | 共享设置服务及浏览、本机索引相关状态；管理员偏好单独按当前用户的正常应用配置文件 `admin-startup.json` 存储，不随项目或通用备份迁移 |

磁盘真实身份和稳定引用 ID 分开。项目切换、旧异步回执、画布历史及外部路径不可用必须有边界检查；不要依据标题、邻接或视觉颜色推断磁盘移动。已确认磁盘映射才重基引用。NTFS 锁是 Windows ACL，不是仅靠清单里的布尔字段；未知权限不得当成解锁。

历史轨道在 [archive/canvas-tracks](../archive/canvas-tracks/README.md) 和 [archive/material-tracks](../archive/material-tracks/README.md)，不参加 Vite 自动发现、现行插件启停和构建。变更需要以本版代码及 [现行功能](CURRENT_FEATURES.md) 为依据；归档与历史专题见 [归档索引](archive/README.md)。

本轮 [架构整合与交付验收总表](architecture/integration-acceptance.md)。
