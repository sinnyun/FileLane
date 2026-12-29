# 画布改造复核

> **历史资料（对应原方案/当时阶段，不是现行功能清单）。** 已按 0.1.3 归类至 [历史索引](history/README.md)，原始过程和验收结论保留。旧轨道/泳道已归档；当前实际功能、界面与代码以 [现行文档中心](README.md)、[功能手册](CURRENT_FEATURES.md) 和 [架构索引](ARCHITECTURE_CURRENT.md) 为准。

以 [总方案](CANVAS_REDESIGN_PLAN.md) 的 37 项功能和 14 个场景为基准。逐场景实测情况见 [验收记录](CANVAS_ACCEPTANCE.md)。本表区分实现位置和实测边界。

## 六阶段复核

| 阶段 | 本轮查到的问题及处理 | 主要核对位置 | 场景 |
|---|---|---|---|
| P0 保存保护 | 跨窗口可能覆盖新版，切项目时可能显示上一项目的保存状态。写入前核对两份版本时间，桌面按项目加文件锁，网页在支持时使用 Web Locks。切项目、关标签前等待写入，失败保留当前文档。 | [项目壳](../src/core/shell/AppShell.tsx)、[文档校验](../src/shared/workspaceValidation.ts)、[桌面宿主](../src-tauri/src/core/host.rs) | T08、T09 |
| P1 无损精简 | 看板、版本入口和重新分析仍有旧称，停用关联插件后存在无效按钮。统一名称，按服务可用性展示，纠正快捷退出顺序。 | [画布](../src/plugins/workspace-reactflow/components/ReactFlowWorkspace.tsx)、[历史看板（已归档）](../archive/material-tracks/feature-material-tracks/components/MaterialTrackBoard.tsx) | T05、T07、T11 |
| P2 统一读取 | 文件监听只更新同路径最后一张卡。改为同步所有磁盘实例，保留独立标题及归档卡。文件组共用查询，分析边按类型区分。 | [状态服务](../src/core/services/state.service.ts)、[分组查询](../src/plugins/feature-project-intelligence/logic/store.ts)、[分析适配](../src/plugins/feature-lineage-tracker/logic/intelMerge.ts) | T01–T04 |
| P3 交互合并 | 读取失败误显示为空文件夹，停靠可能重读，插入节点未校验拆分后的两条线。补上重试、选择状态和提交前校验，保留原端口和标签。 | [目录浏览](../src/plugins/workspace-reactflow/components/QuickPeekPopover.tsx)、[历史阶段命令（source.zip 内 core/services/stageCommands.ts）](../archive/canvas-tracks/source.zip)、[连线菜单](../src/plugins/feature-flow-assist/logic/menus.ts) | T04–T07、T11 |
| P4 新关系写入 | 原先用数组序号标识关系，改名后撤销可能还原过期路径。改用独立 ID，兼容旧边。磁盘重命名同步更新历史中的当前定位和人工覆盖，交付快照保持原值。Windows 以卷序列号和文件 ID 核对身份。 | [文件关系](../src/plugins/feature-lineage-tracker/logic/objectGraph.ts)、[磁盘同步](../src/core/file-tools/sync.ts)、[身份核对](../src/core/shell/fileIdentity.ts) | T01、T02、T08、T09、T14 |
| P5 复用查询 | 侧栏与看板已有详情，底部面板缺少同一入口。三处共用物料详情，独立记忆固定目标、复核筛选和排序。补充单项移除和关系类型筛选。 | [物料详情](../src/plugins/feature-project-intelligence/components/MaterialDetails.tsx)、[关联面板](../src/plugins/feature-lineage-tracker/components/BottomLineagePanel.tsx)、[关系编辑](../src/plugins/feature-lineage-tracker/components/ObjectLinks.tsx) | T10、T12–T14 |

## 功能核对索引

| 总方案编号 | 核对结果 |
|---|---|
| A1–A3 | 目录浮窗与停靠共用浏览器。仅有两类内容时展示页签。聚焦与胶囊保留独立用途。 |
| A4–A8 | 物料看板、文件组名称与数量、显示方式、关联、重新分析使用统一入口文案。 |
| B1–B5 | 布局与业务成员独立。目录、看板与分析结果共用组查询。旧版本卡保留封面 ID，缺失时提示。 |
| C1–C5 | 浏览、展开子节点、查看成员、展开此组和单独显示分别作用于对应范围。 |
| C6–C10 | 精简按项目设置。临时摆放与引用卡分开，修改中按卡存储，归档浏览独立。 |
| D1–D3 | 卡片线保留端口与备注。推断、裁决、解除各自处理。上下游面板保留直接与全链切换。 |
| D4–D7 | 配对徽标限定目录范围。临时对照需显式建立关系。预设与关系分开，增加统一清除高亮和聚焦入口。 |
| E1–E3 | 快速预览共用命令。分支与阶段推进共用命令，物料看板和阶段泳道分别保留。 |
| E4–E7 | 保留卡内布局、画布排列、定位、聚焦与修改中各自范围。目录规则、交付弹窗按当前目标初始化。 |

## 存储和恢复边界

- 首次新增文件对象关系后，桌面工作区使用同目录的 `.filelane/project.json.v2`，网页使用带 `:v2` 后缀的缓存键。v1 保留升级前内容。旧客户端看不到之后的 v2 编辑。
- 发现旧版在升级后被修改时停止覆盖。保留两份文档，分别核对业务关系与交付记录。当前没有自动三方合并。并发检测依赖保存时间，绕过客户端且保留原保存时间的直接文件改写不在检测保证内。
- 缺失或身份变更的对象暂停参与追溯。选择仍存在的关联对象，打开「关联 → 文件关系」，选定目标后使用「重新定位到所选文件」。仅重命名保持身份，跨卷复制或其他软件原子替换文件可能要求确认。
- 固定目标、排序和复核筛选保存在当前设备，按项目和面板分开。关闭网页存储时仅在当前组件生命周期内有效。业务归属随项目保存。
- 性能结果要按测试环境区分。文件扫描、前端拖动、桌面进程内存分别计量，不能互相替代。
