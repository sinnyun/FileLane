# FileLane 归档文档与历史证据索引

本目录收纳 FileLane 的历史规划、专题设计文档、性能研究数据、阶段验收记录及截图证据。日常使用与开发请优先阅读根目录的现行文档：[文档中心](../README.md)、[现行功能与操作手册](../CURRENT_FEATURES.md)、[现行架构与代码索引](../ARCHITECTURE_CURRENT.md)、[工作空间与图标契约](../workspace-architecture.md) 与 [Windows 安装、更新与发布](../windows-release.md)。

> 历史记录与阶段验收均保留原始上下文，不作为当前版本的完整功能承诺；如需核对现行行为，请以现行文档与实际代码为准。

## 目录结构

```text
docs/archive/
├─ specs/        # 各模块专题设计与操作说明（24 篇）
├─ planning/     # 产品规划、产品评审、画布重构方案与早期构想（13 篇）
├─ performance/  # P6 大画布性能研究、混合渲染文档与历史 CSV 数据（9 份）
├─ acceptance/   # 阶段性完整验收报告（3 篇）
└─ evidence/     # 18 个阶段截图/校验证据目录与图标主题预览图
```

## 1. 专题设计与实现说明（`specs/`）

| 类别 | 文档 |
| --- | --- |
| 工作空间与界面 | [WORKSPACE_CHROME.md](specs/WORKSPACE_CHROME.md) · [FLOATING_PANELS.md](specs/FLOATING_PANELS.md) · [ACTION_ICONS.md](specs/ACTION_ICONS.md) |
| 全局档案与软件管理 | [PUBLIC_ARCHIVE.md](specs/PUBLIC_ARCHIVE.md) · [GITHUB_APP_DOWNLOADS.md](specs/GITHUB_APP_DOWNLOADS.md) |
| 主工作台与文件夹交互 | [FOLDER_WORKBENCH_IMPLEMENTATION.md](specs/FOLDER_WORKBENCH_IMPLEMENTATION.md) · [WORKBENCH_SPACING.md](specs/WORKBENCH_SPACING.md) · [WORKBENCH_PATH_SYNC.md](specs/WORKBENCH_PATH_SYNC.md) · [FOLDER_WORKBENCH_RELATIONS.md](specs/FOLDER_WORKBENCH_RELATIONS.md) · [BROWSER_CANVAS_FOLDER_REFERENCE.md](specs/BROWSER_CANVAS_FOLDER_REFERENCE.md) · [CANVAS_EDGE_APPEARANCE.md](specs/CANVAS_EDGE_APPEARANCE.md) |
| 文件夹内部与菜单 | [FOLDER_GRID_INTERACTION.md](specs/FOLDER_GRID_INTERACTION.md) · [FOLDER_GRID_SIZE.md](specs/FOLDER_GRID_SIZE.md) · [FOLDER_FOCUS_PLUGIN.md](specs/FOLDER_FOCUS_PLUGIN.md) · [FOLDER_VERSION_DISPLAY.md](specs/FOLDER_VERSION_DISPLAY.md) · [FILE_CONTEXT_MENU.md](specs/FILE_CONTEXT_MENU.md) |
| 项目库与系统集成 | [project-library.md](specs/project-library.md) · [ARCHIVE_LOCK_RECOVERY.md](specs/ARCHIVE_LOCK_RECOVERY.md) · [APP_ADMIN_STARTUP.md](specs/APP_ADMIN_STARTUP.md) · [SYSTEM_QUICKLOOK.md](specs/SYSTEM_QUICKLOOK.md) · [RUSTYFILES.md](specs/RUSTYFILES.md) |
| 设置与测试指南 | [plugin-settings.md](specs/plugin-settings.md) · [rustyfiles-settings.md](specs/rustyfiles-settings.md) · [TESTING.md](specs/TESTING.md) |

## 2. 产品规划、评审与早期研究（`planning/`）

| 文档 | 说明 |
| --- | --- |
| [STUDIO_PRODUCT_REVIEW.md](planning/STUDIO_PRODUCT_REVIEW.md) · [未来.txt](planning/未来.txt) | 工作室工具产品评审、改进建议与早期工作流设想 |
| [PRODUCT_AND_TECH_PLAN.md](planning/PRODUCT_AND_TECH_PLAN.md) | 早期总体需求与分期技术规划（含已归档轨道与泳道设想） |
| [CANVAS_REDESIGN_PLAN.md](planning/CANVAS_REDESIGN_PLAN.md) · [CANVAS_REDESIGN_REVIEW.md](planning/CANVAS_REDESIGN_REVIEW.md) | 早期画布重构路线与复核 |
| [CANVAS_FEATURE_AUDIT.md](planning/CANVAS_FEATURE_AUDIT.md) · [CANVAS_CONTEXT_VIEWS.md](planning/CANVAS_CONTEXT_VIEWS.md) · [CANVAS_RELATION_MODEL.md](planning/CANVAS_RELATION_MODEL.md) · [CANVAS_FOLDER_WORKBENCH.md](planning/CANVAS_FOLDER_WORKBENCH.md) | 画布功能审计、视图参考、关系模型与工作台初始约定 |
| [LATTICE_INTEGRATION.md](planning/LATTICE_INTEGRATION.md) · [REACT_FLOW_ECOSYSTEM.md](planning/REACT_FLOW_ECOSYSTEM.md) · [PLUGIN_BOUNDARY_AUDIT.md](planning/PLUGIN_BOUNDARY_AUDIT.md) · [RUSTYFILES-GAPS.md](planning/RUSTYFILES-GAPS.md) | 生态调研、插件边界审计与早期 Windows/RustyFiles 补全清单 |

## 3. 大画布性能研究与数据（`performance/`）

- 机制与回归指南：[CANVAS_P6_HYBRID_INTEGRATION.md](performance/CANVAS_P6_HYBRID_INTEGRATION.md) · [CANVAS_PERFORMANCE_TESTING.md](performance/CANVAS_PERFORMANCE_TESTING.md)
- 历史研究与原型：[CANVAS_P6.md](performance/CANVAS_P6.md) · [CANVAS_P6_SPATIAL_PROTOTYPE.md](performance/CANVAS_P6_SPATIAL_PROTOTYPE.md)
- 历史 CSV 数据：[ROUND13](performance/CANVAS_P6_ROUND13.csv) · [HYBRID3](performance/CANVAS_P6_HYBRID3.csv) · [HYBRID4B](performance/CANVAS_P6_HYBRID4B.csv) · [INITIAL](performance/CANVAS_P6_HYBRID_PRODUCTION_INITIAL.csv) · [FINAL](performance/CANVAS_P6_HYBRID_PRODUCTION_FINAL.csv)

## 4. 阶段验收报告与原始证据（`acceptance/` · `evidence/`）

- 验收报告：[管理员与工作台交互验收](acceptance/ADMIN_WORKBENCH_INTERACTION_ACCEPTANCE.md) · [项目库防删锁验收](acceptance/PROJECT_LIBRARY_LOCK_ACCEPTANCE.md) · [早期画布验收](acceptance/CANVAS_ACCEPTANCE.md)
- 原始证据目录（`evidence/`）：包含 `public-archive-evidence/`、`action-icons-evidence/`、`browser-markup-evidence/`、`project-markup-evidence/`、`library-markup-evidence/`、`floating-panels-evidence/`、`canvas-p6-evidence/`、`admin-mode-evidence/`、`project-library-lock-evidence/`、`workbench-geometry-evidence/`、`file-marquee-evidence/`、`filename-ellipsis-evidence/`、`version-group-evidence/`、`folder-focus-browser-evidence/`、`folder-focus-evidence/`、`folder-workbench-evidence/`、`folder-workbench-expanded-evidence/`、`canvas-browser-reference-evidence/` 以及 [icon-themes.png](evidence/icon-themes.png)。

## 5. 非运行源码归档（仓库根目录 `archive/`）

- [画布轨道归档](../../archive/canvas-tracks/README.md)：阶段泳道、旧轨道布局与相关测试归档。
- [物料轨道归档](../../archive/material-tracks/README.md)：原看板插件目录与停用测试，不参与当前构建与运行。
