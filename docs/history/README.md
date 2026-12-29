# 历史规划、研究与归档索引

本目录是状态索引，不移动旧 Markdown 文件，不破坏原来链接和 Git blame。**历史记录不是 0.1.3 功能承诺。** 对新增开发请先阅读 [现行文档中心](../README.md)、[实际功能与操作](../CURRENT_FEATURES.md) 与 [架构和源码](../ARCHITECTURE_CURRENT.md)。

## 产品规划、交互草案和参考研究

| 历史文档 | 性质和目前的边界 |
| --- | --- |
| [PRODUCT_AND_TECH_PLAN](../PRODUCT_AND_TECH_PLAN.md) | 早期总体需求、分期清单／旧产品设计，包含曾实现或规划的轨道与泳道；不作为当前模块清单 |
| [CANVAS_REDESIGN_PLAN](../CANVAS_REDESIGN_PLAN.md) · [CANVAS_REDESIGN_REVIEW](../CANVAS_REDESIGN_REVIEW.md) | 早期画布改造的原始路线与复核；保留思路和当时实现状态，不恢复旧轨道 |
| [CANVAS_FEATURE_AUDIT](../CANVAS_FEATURE_AUDIT.md) · [CANVAS_CONTEXT_VIEWS](../CANVAS_CONTEXT_VIEWS.md) · [CANVAS_RELATION_MODEL](../CANVAS_RELATION_MODEL.md) | 旧取舍、Anytype 参考、关系模型与未来视图的想法；现行关系以实际代码和工作台关联文档为准 |
| [CANVAS_FOLDER_WORKBENCH](../CANVAS_FOLDER_WORKBENCH.md) | 当前工作台的原始需求与初始实施约定；后续几何和交互改变见 [主工作台现行说明](../FOLDER_WORKBENCH_IMPLEMENTATION.md) |
| [LATTICE_INTEGRATION](../LATTICE_INTEGRATION.md) · [REACT_FLOW_ECOSYSTEM](../REACT_FLOW_ECOSYSTEM.md) | 早期生态和 Lattice 接入状态，含已退出运行的泳道/轨道等功能 |
| [PLUGIN_BOUNDARY_AUDIT](../PLUGIN_BOUNDARY_AUDIT.md) | 当时插件职责审查与改造历史；现行守卫与插件目录是当前约束 |
| [RUSTYFILES-GAPS](../RUSTYFILES-GAPS.md) | 早期 Windows/RustyFiles 补全清单和当时六阶段实现；当前入口以 [RustyFiles 集成](../RUSTYFILES.md)、[系统 QuickLook](../SYSTEM_QUICKLOOK.md) 与代码为准 |
| [CANVAS_ACCEPTANCE](../CANVAS_ACCEPTANCE.md) | 早期画布阶段验收，不作为最新版完整通过证明 |

## 实际归档的非运行源码

- [画布轨道归档](../../archive/canvas-tracks/README.md)：阶段泳道、旧轨道布局、阶段工作流插件与相关测试的 `source.zip`；恢复前需在独立目录查看并按需合并。
- [物料轨道归档](../../archive/material-tracks/README.md)：原看板插件完整目录和停用测试；不在当前插件自动发现范围、不随当前应用运行。
- 旧工程中相关 stage 元数据、关系和原引用保留；不要因为运行轨道已移除而删除用户工程数据。版本和项目分析留在运行代码。

原文中的旧源码链接若曾随归档失效，已改为现有的归档入口，保持原上下文与文件名。只保留开发史，不擅自清理 archive 中的原代码或者恢复运行。

## 大画布研究与性能记录

- [CANVAS_P6](../CANVAS_P6.md)：原生 P6 基线、目标、各轮过程及实测数据。
- [CANVAS_P6_SPATIAL_PROTOTYPE](../CANVAS_P6_SPATIAL_PROTOTYPE.md)：独立空间命中与分层绘制试验，曾是非默认构建；不等同于当前正式功能。
- [CANVAS_P6_HYBRID_INTEGRATION](../CANVAS_P6_HYBRID_INTEGRATION.md)：正式合并机制和 production2 冻结验收（机制仍适用；数据为对应历史候选）。
- 历史 CSV： [ROUND13](../CANVAS_P6_ROUND13.csv) · [HYBRID3](../CANVAS_P6_HYBRID3.csv) · [HYBRID4B](../CANVAS_P6_HYBRID4B.csv) · [INITIAL](../CANVAS_P6_HYBRID_PRODUCTION_INITIAL.csv) · [FINAL](../CANVAS_P6_HYBRID_PRODUCTION_FINAL.csv)。
- 原始证据：[P6 证据目录](../canvas-p6-evidence/README.md)（保留原始场景记录、截图索引、真实测量）；后续测试使用 [性能回归手册](../CANVAS_PERFORMANCE_TESTING.md)。

不从历史性能样例推断现行所有 5k/10k 复杂图符合目标。每个新 Variant 保留独立 manifest 和结果，不覆盖冻结基线。

## 阶段验收与截图

详见 [文档中心的证据索引](../README.md#验收结果与原始证据按阶段不等于现行操作规范)。早期工作台轮路由、拖拽空白等和当前有出入的验收记录照原样保留，有更新说明时优先读更新说明。不要用新行为改写历史真实测量。
