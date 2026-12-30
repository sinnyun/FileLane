# FileLane 文档中心

**现行基线为 0.1.3 工作树，包含统一工作空间与 Kubai 图标主题。** 本索引依据该版本实际入口、源码及已有验收整理，不意味着所有历史计划均已实现。未来功能调整先更新相应现行文档，再将运行结果补到验收记录。

## 使用和维护（现行）

| 想了解什么 | 文档 |
| --- | --- |
| 安装、启动、主要功能和项目安全 | [项目首页 README](../README.md) · [现行功能与操作手册](CURRENT_FEATURES.md) |
| 浏览、真实文件夹画布、文件卡、拖放、手动焦点、聚焦浏览、版本和外联 | [现行功能与操作手册](CURRENT_FEATURES.md) · [主工作台](FOLDER_WORKBENCH_IMPLEMENTATION.md) |
| 文件操作、系统预览、Windows 集成 | [文件右键菜单](FILE_CONTEXT_MENU.md) · [系统 QuickLook](SYSTEM_QUICKLOOK.md) · [RustyFiles 集成](RUSTYFILES.md) |
| 文件夹内部交互与独立设置 | [文件网格](FOLDER_GRID_INTERACTION.md) · [网格大小](FOLDER_GRID_SIZE.md) · [手动焦点区](FOLDER_FOCUS_PLUGIN.md) · [版本显示](FOLDER_VERSION_DISPLAY.md) |
| 工作台真实几何与路径 | [一级间距及子目录展开](WORKBENCH_SPACING.md) · [路径同步](WORKBENCH_PATH_SYNC.md) · [外联引用与浏览联动](BROWSER_CANVAS_FOLDER_REFERENCE.md) |
| 文件和节点关系 | [跨分区文件关联](FOLDER_WORKBENCH_RELATIONS.md) · [连线样式](CANVAS_EDGE_APPEARANCE.md) |
| 项目库归档、权限、迁移 | [项目库](project-library.md) · [独立恢复脚本](ARCHIVE_LOCK_RECOVERY.md) · [程序管理员启动](APP_ADMIN_STARTUP.md) |
| 设置与插件架构 | [现行架构与代码索引](ARCHITECTURE_CURRENT.md) · [工作空间、面板与图标契约](workspace-architecture.md) · [设置对照](rustyfiles-settings.md) · [插件设置声明](plugin-settings.md) |
| 大画布优化与数据边界 | [混合渲染机制](CANVAS_P6_HYBRID_INTEGRATION.md) · [性能复测](CANVAS_PERFORMANCE_TESTING.md) |
| 本地隔离测试、复测入口、发布 | [测试导航](TESTING.md) · [Windows 正式发布与在线更新](windows-release.md) |

## 后续开发工作区（未发布）

- [通用浮动面板](FLOATING_PANELS.md)：0.1.3 之后的新底座、设置及真实文件夹聚焦面板接入，记录操作、持久化、模态、关闭保护、最简开发示例和推荐迁移顺序。本条不属于上方已发布 0.1.3 的功能基线，也不表示其它推荐面板已经迁移。

- [三个工作空间布局与共享文件浏览](WORKSPACE_CHROME.md)：12-30 标注改版，记录浏览、项目画布、项目库的新布局，以及共享 SearchField、地址与工具栏、全局搜索和专用宿主职责。属于本地开发阶段，不代表已经发布；复测使用隔离真实 Chromium。

- [全局档案与快捷档案](PUBLIC_ARCHIVE.md)：跨项目素材、整套资料夹、分组标签、模板配色、共用文件浏览与双向取用。含存储结构、迁移及并发保护、使用和定向复测说明；仍为本地开发阶段，原生验收以独立记录为准。

- [GitHub 软件管理](GITHUB_APP_DOWNLOADS.md)：本地开发阶段，记录公开 Release 的版本及安装包选择、下载校验、管理安装与定向复测；未运行真实安装器，未发布。

- [操作图标与主题规范](ACTION_ICONS.md)：12-30 操作图标整理及共享动态注册接口，记录新增 Kubai 图标、开发接入、可访问性、原生输入例外和定向回归方法。

## 验收结果与原始证据（按阶段，不等于现行操作规范）

| 阶段 | 验收记录 / 原始证据 |
| --- | --- |
| 12-30 操作图标统一（未发布） | [共享图标规范](ACTION_ICONS.md) · [隔离 Chromium 代表样本验收](action-icons-evidence/) |
| 12-30 工作空间标注改版（未发布） | [共享布局与边界](WORKSPACE_CHROME.md) · [浏览验收](browser-markup-evidence/README.md) · [项目画布验收](project-markup-evidence/README.md) · [项目库验收](library-markup-evidence/README.md) |
| 0.1.3 管理员启动、工作台几何、滚轮、框选、文件名省略、版本同框、聚焦联动和系统 QuickLook | [完整验收](ADMIN_WORKBENCH_INTERACTION_ACCEPTANCE.md)；[管理员截图](admin-mode-evidence/) · [几何截图](workbench-geometry-evidence/) · [框选截图](file-marquee-evidence/) · [省略截图](filename-ellipsis-evidence/) · [版本截图](version-group-evidence/) · [聚焦浏览截图](folder-focus-browser-evidence/) |
| 0.1.3 项目库防删锁、云路径和管理员操作 | [防删锁验收](PROJECT_LIBRARY_LOCK_ACCEPTANCE.md) · [隔离截图](project-library-lock-evidence/) |
| 12-28/29 早期工作台及焦点区阶段 | [工作台](folder-workbench-evidence/README.md) · [焦点区](folder-focus-evidence/README.md) · [扩展工作台](folder-workbench-expanded-evidence/README.md) · [浏览外联、连线、轮路由旧阶段](canvas-browser-reference-evidence/README.md) |
| P6 大画布性能 | [测试说明](CANVAS_PERFORMANCE_TESTING.md) · [场景、截图索引和原始记录](canvas-p6-evidence/README.md) · [分阶段 CSV 和历史说明索引](history/README.md#大画布研究与性能记录) |
| 较早画布阶段 | [阶段验收](CANVAS_ACCEPTANCE.md)（历史） · [完整历史目录](history/README.md) |

**证据保留原则：** 旧阶段的截图、测试数值、阶段记录不覆盖或伪装成新版实测。若旧行为后来改变（如滚轮到边缘归属、节点空白拖动、早期焦点布局），以 0.1.3 现行功能与最新验收为准；旧证据仍作为回归历史保存。未在实际环境验证的能力不要从截图、源码或测试计数推断为已全面通过。

## 历史设计与源码归档

[历史规划与原型索引](history/README.md) 集中列出原始产品规划、参考研究、架构审查、旧画布方案、实验和历史测试数据。为保持长期引用及 Git 追溯，各原文保留原文件路径，明确标注历史状态，不作为当前功能清单。

旧物料轨道和阶段泳道代码已分别保存于 [archive/material-tracks](../archive/material-tracks/README.md) 与 [archive/canvas-tracks](../archive/canvas-tracks/README.md)。原源码不参与现行插件自动注册或发布；归档不意味着恢复旧功能。

## 下一次开发时如何维护

- 新增或修改功能：在现行操作说明、实际源码索引及最相关的专题文档同步描述。用户可见的菜单名、手势、数据写入范围必须与代码一致。
- 新的验收：记录对应版本／源码、测试设备、真实输入与测试夹具、通过和未覆盖范围。结果与旧记录分开，不覆盖历史证据。
- 历史计划：保留原始设计，不在旧计划上反向勾选新功能。只有实际恢复到运行代码且经验证的功能才能进入现行清单。
- 开发验证优先选择 [定向测试](TESTING.md)；需要新原生镜像时用隔离入口，不对正常软件进程或真实项目文件做破坏性试验。
