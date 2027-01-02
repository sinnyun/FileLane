# FileLane 现有业务插件 → 功能扩展迁移规划（第 5 项，历史决策）

> **已执行阶段性实施。** 用户于 2027-01-02 批准执行第 5 项，本页保留审批前逐项规划与判断依据，正文中“待审阅、建议、待验证”是当时的状态，而非当前完成情况。实际改动、可用能力、标准 ZIP、测试、尚未放行范围以 [第 5 项实施与验收](business-plugin-migration-implementation.md) 为准。审批并不意味着外置生产写入和高风险业务已完成迁移。

**结论：不是把 29 个前端插件、11 个 Rust 工厂全部变成 ZIP。** FileLane 的产品价值在于统一文件浏览、画布、资产库、项目库和工作室。应将可独立演进的格式／计算能力从现有业务调用方拆出来；数据、文件事务、复杂交互和系统协调仍由宿主或现有内置 Cordis 插件负责。原规划阶段尚未执行业务迁移；本页作为历史设计不改变启用偏好、不卸载内置插件、不发布扩展。

- 审查基线：FileLane `b63e620`（2027-01-02，A1–A7 改造后）；独立 FileLane-Extensions 本机 checkout `19691fd`。统计 29 个 `src/plugins/*/index.ts`、11 个 Cargo feature 工厂，以及独立仓库六种扩展。这里的数量不是建议外置数量。
- 相关现行约束：[插件架构 C](../plugin-architecture.md)、[宿主改造及验收](roadmap.md)、[现行源码索引](../ARCHITECTURE_CURRENT.md)、[前端审计](frontend-audit.md)、[原生审计](native-audit.md)。本轮 1–4 项已完成整合与验收，见 [架构整合验收总表](integration-acceptance.md)。这份规划当时只为 M1 评审定范围；此后实际阶段见上方实施与验收。
- **“插件”两种交付方式**：内置 TS/Rust Cordis 插件（随 FileLane 安装包发布）与可单独安装/更新的 ExtensionHost 子扩展（独立 EXE + manifest）。两者各用原有实例及生命周期，不能为了移动业务，把 TS/Rust Context、业务数据库或 Windows 句柄给 EXE。由设置统一展示管理信息，不代表运行方式相同。

## 一、推荐清单：按迁移收益而非代码量排序

| 优先级 | 应做什么 | 为什么 |
|---|---|---|
| M1，已有协议、低风险 | 统一已有 SHA256/文本检查/媒体能力的入口，并研究分离工作室的 PNG/PSD/PSB 等只读尺寸/DPI 检查；第一批每类只做一个实际能力 | 可以使用现有 V1 媒体、V2 报告，不建新内核。预览、检查和文件工具的消费入口已存在；弱耦合格式逻辑可独立版本迭代 |
| M2，独立格式能力 | 验证 PDF/专业设计格式的额外预览、独立图像元数据与 OCR 报告、可选解析器；现有 RAW/PSD/PDF/系统 Shell 快路径默认保留 | 格式支持确实有独立发布价值；但常用格式性能、云盘和原始文件身份不可因外置复制/启动而退化 |
| M3，结构化专业文件能力 | `.tdraw` 模板变量扫描，印刷尺寸结构化读取；之后视需求评估其他格式的结构化检查 | 需要严谨的领域返回值（有序槽位、单位、原始来源、警告），V2 报告不能直接替代工作室/资产数据库输入 |
| M4，受控产物能力（另行批准） | 审阅 PDF 编码、母版拼版等纯输出执行器；业务编排、文件输出提交、项目登记仍属于宿主 | 需要最小写入/输出契约、参数、任务与回退，当前只读 Worker 不支持；不与外部软件托管混在同一个试点 |
| M5，高风险、暂不迁移 | 下单打包事务、项目归档/恢复、完整 Eagle 索引、AI 向量与治理、TraceDraw/CDR/MCP 会话、高频文件索引及画布交互 | 状态/权限/数据规模/交互强耦合；保留现有内置边界比外置更可靠。只有真实新需求和收益证据再评审子能力 |

**我的首批建议是格式属性检查与文件校验入口对齐，不是 TraceDraw 全量外置。** SVG、Netpbm、WAV、模型、文本、完整性扩展已经提供真实独立能力。先复用、测量和消除重复入口，不额外制造功能相同的新扩展；例如现有文本行数和文件 SHA256 不再各开发第二个 Worker。

## 迁移之前的公共入口状态（与并行 1–4 项核对）

- 统一插件页复用原宿主配置与包宿主设置贡献；前端、后端、package 各自身份及启停、安装/更新边界不变。当前工作树的 [PluginManagerModal](../../src/core/shell/PluginManagerModal.tsx) 可用设置贡献组合扩展视图、在宿主不可用时提供恢复入口；最终统一管理实际 Chromium 7/7、旧仓库及 ZIP 相关 15/15，独立 Windows 应用的前后端宿主实际启停也已通过。
- 当前工作树的 [toolSelection](../../src/core/file-tools/fileExtensionActions.ts) 校验完整选区（本地/格式/容量/重复），沿用 [FileToolSlot、WorkspaceContribution](../../src/core/services/ui.service.ts)。[feature-extension-host](../../src/plugins/feature-extension-host/index.ts) 使用原 task-panel 工作区槽提供后台规则，本身不是新调度器。共享 UI 的实际四工作区和任务可见性以本轮验收为准。现有 14 个内置文件工具仍保留专用操作合同，不宣称已全部实现动态包注册或能用当前 V2 替换。
- 独立仓库直接包验收 184/184，宿主真实 Windows 集成 5/5，模式/更新/故障恢复另见 [交付验收](extension-delivery-acceptance.md)。本规划不靠添加未经本轮验证的新协议给前述迁移铺路。

## 二、所有现有前端插件的处理决定（29/29）

表中编号 M1–M5 对应上面的迁移阶段；“保留”指继续作为现有 Cordis 内置实现，不改日常操作和数据格式。每行名称链接实际装配入口，而不是只有 manifest 展示名。若某项同时有“保留 + 评估”，仅评估右栏明确指定的纯能力。

| 前端插件 ID／用途 | 输入 → 输出／依赖与状态 | 本次规划 |
|---|---|---|
| [feature-app-manager](../../src/plugins/feature-app-manager/index.ts) 应用与工具 | 设置、标题动作、bridge/tasks/floatingPanels → 下载/安装状态、启动；native managed_apps 拥有应用路径和生命周期 | **保留**。它为扩展提供执行依赖状态，不是扩展本身。普通应用不因主程序关闭而退出，受管协作应用另行授权 |
| [feature-auto-layout](../../src/plugins/feature-auto-layout/index.ts) 自动布局 | canvasState 中节点/关系/几何 → 批量坐标、撤销；UI toolbar/menu | **保留**。高频内存计算不能走文件 Worker。若以后有大型离线布局算法，再比较布局专属纯输入/输出，而不是传 WorkspaceDocument 或 Context |
| [feature-branch](../../src/plugins/feature-branch/index.ts) 复制分支 | 当前节点 ID → 复制节点、连线；canvasState/branchItem；默认关闭 | **保留**。是画布编辑动作，不是文件复制工具；不需要 ZIP |
| [feature-canvas-profile](../../src/plugins/feature-canvas-profile/index.ts) 交互模式与连线建卡 | 连线、事件、当前模式/视图 → 待创建节点和连线浮层；canvasState/UI | **保留**。属于帧内编辑与用户状态 |
| [feature-extension-host](../../src/plugins/feature-extension-host/index.ts) 功能扩展宿主 | package records → 子作用域、工具/检查器/媒体贡献；bridge/ui/assetMedia/tasks/floatingPanels | **保留且不能自我迁移**。停用后设置仍应可恢复它；各能力从子作用域注册，不新增平行宿主 |
| [feature-file-relation-card](../../src/plugins/feature-file-relation-card/index.ts) Schema 端口 | CanvasItem/关系 + Schema → 连接规则、面板数据；validator、监听；默认关闭 | **保留**。连接校验和字段定义不是外部文件 inspector |
| [feature-flow-assist](../../src/plugins/feature-flow-assist/index.ts) 流程辅助 | assist/bridge/canvasState/UI → 撤销辅助、键盘、剪贴板、对齐、端口校验 | **保留**。同一历史和事件链，禁止 Worker 直接增删画布或运行剪贴板操作 |
| [feature-folder-container](../../src/plugins/feature-folder-container/index.ts) 折叠容器 | 节点/尺寸/子项 → 折叠、适配尺寸、world overlay；canvasState | **保留**。布局与真实目录归属不能混淆 |
| [feature-folder-focus](../../src/plugins/feature-folder-focus/index.ts) 焦点区 | metadata.workingFiles/workingOpen、节点预览/拖放 → 焦点/主网格投影 | **保留**。停用仍保留标记；拖放不移动磁盘原件；不将该 metadata 给 Worker 写入 |
| [feature-folder-workbench](../../src/plugins/feature-folder-workbench/index.ts) 画布主容器 | canvasState/bridge → 分区几何、子目录、引用、工具栏；项目 extensions | **保留**。唯一现有持久化模型，保持嵌套、移动、缩放和撤销 |
| [feature-layer-gizmo](../../src/plugins/feature-layer-gizmo/index.ts) 变换控件 | 选区和指针 → 多选/几何/手柄；canvasState overlay | **保留**。无磁盘文件输入或离线报告 |
| [feature-lineage-tracker](../../src/plugins/feature-lineage-tracker/index.ts) 血缘与跨区关系 | graph、选区、关系快照 → 关系画布/可编辑关联；监听 workspace 与画布事件 | **保留**。显示、手动关系及 ObjectGraph 权威写入仍在现有业务；算法候选见项目智能，不迁移关系编辑 |
| [feature-lod-scheduler](../../src/plugins/feature-lod-scheduler/index.ts) LOD | 视口/R树/LRU/缩略图批事件 → 可见请求、加载代数及显示 URL | **保留**。可将特定解码实现接入现有提供方，不能逐节点启动 EXE 代替 LOD |
| [feature-order-pack](../../src/plugins/feature-order-pack/index.ts) 下单整理 | 项目/行数据、材料尺寸、数量/复制选项 → studio-tab/打包 | **保留面板与控制器**；M1/M3 抽取只读印刷格式检查，M5 事务不迁移 |
| [feature-photowall](../../src/plugins/feature-photowall/index.ts) 照片墙 | scan/query/chunk events、目录或归档 → 布局、画布节点、搜索 | **保留**。只使用已有媒体/索引提供方；外置不得另扫整个根 |
| [feature-project-intelligence](../../src/plugins/feature-project-intelligence/index.ts) 智能与折叠 | 项目规则、索引快照、版本和文件变化 → 分析、覆盖/交付、画布和侧栏 | **保留规则/状态/写入**；M3 后确有收益才考虑纯命名规则或图像相似计算，当前协议不支持完整项目 |
| [feature-project-scaffold](../../src/plugins/feature-project-scaffold/index.ts) 模板建项 | publicArchive 可选服务、当前项目/模板/行变量/批量 → studio-tab 与输出文件 | **保留编辑和工作台**。M3 扫描、M4 纯生成器可以分开评估；保留无项目的独立批量生成 |
| [feature-public-archive](../../src/plugins/feature-public-archive/index.ts) 资产库 | 真实/托管/索引条目、分组、标签、来源/模板 → 资产视图/收藏/跨项目引用；assetMedia | **保留领域工作区**。M1–M3 外置预览/报告/模板读取；完整资产库、Eagle 和 AI 不外置 |
| [feature-review-deck](../../src/plugins/feature-review-deck/index.ts) 审阅 | 有序页/标题、画布选区、方向/大小/版本 → studio-tab/PDF | **保留页序、编辑、确认及产物登记**；M4 评估纯 PDF 编码执行器 |
| [feature-tracedraw](../../src/plugins/feature-tracedraw/index.ts) 绘图桥 | bridge/UI/tasks → tracedraw 服务、应用/MCP 状态和专业文档操作 | **保留现有适配**；M3 独立 .tdraw 文件读取，M4 零外部应用纯生成；M5 CDR/MCP 暂留 |
| [feature-web-host-bridge](../../src/plugins/feature-web-host-bridge/index.ts) Web 调试 | 模拟目录/IPC、bridge/canvasState → 测试浏览与预览 | **保留**。测试/预览适配不是 Windows 插件包；保留无外部 Worker 的可测性 |
| [ui-dialogs](../../src/plugins/ui-dialogs/index.ts) 重命名/连线弹窗 | UI intent、选择的节点/关系、输入文本 → 对应业务更新 | **保留**。真实文件重命名仍由共享文件事务 |
| [ui-inspector](../../src/plugins/ui-inspector/index.ts) 检查器 | 选区和 inspectorFields → 属性面板 | **保留**。扩展通过现有声明式检查器/AssetMedia 槽进入；不把面板或 React 代码打进 ZIP |
| [ui-quicklook](../../src/plugins/ui-quicklook/index.ts) 内置/系统预览 | 选区真实路径、快捷键 → 系统 QuickLook 或内置预览 | **保留**。外置媒体由已有图像/模型贡献打开；系统 QuickLook 不能改为 Worker 假窗口 |
| [ui-settings](../../src/plugins/ui-settings/index.ts) 设置 | 各插件设置贡献、管理员、备份/缓存/诊断 → 统一设置 | **保留**。宿主管理不是可卸载普通业务；插件供给字段不自建设置外壳 |
| [ui-theme](../../src/plugins/ui-theme/index.ts) 主题 | 外观偏好 → 共享主题/图标/预设 | **保留**。视觉统一应复用主题，不从外部 EXE 加载 CSS/JS |
| [ui-updater](../../src/plugins/ui-updater/index.ts) 更新 | FileLane 版本和更新信息 → 官方应用更新 | **保留**。主程序与各扩展分开发布，避免扩展通道取得主程序更新权限 |
| [workspace-library](../../src/plugins/workspace-library/index.ts) 项目库 | 本机目录、项目索引、元数据及自动备份 → 项目库工作区 | **保留**。归档清单/ACL/分卷及同步恢复不属于格式报告；可使用已有格式提供方 |
| [workspace-reactflow](../../src/plugins/workspace-reactflow/index.ts) 主画布 | WorkspaceDocument、历史、真实文件、拖放及共享服务 → 单一画布 | **保留**。任何独立能力通过 现有 UI 槽与领域服务贡献，不替换画布 DOM、状态或保存入口 |

所以 29 个入口均不建议整包删除/搬移。它们可以继续按现有默认值启停；外置后仅收窄真正冗余的执行实现（且必须满足下面的下线条件）。文件浏览、Main/AppShell、快捷收藏、FloatingPanel、FileContextMenu/FileTools、TaskService 本来属于 core，不在这 29 个入口中，也不是待迁的遗漏项。

## 三、全部 Rust 内置工厂（11/11）和应保留的原生服务

工厂注册由 [lib.rs](../../src-tauri/src/lib.rs) 的 Cargo feature 决定，运行时偏好不代表可从 ZIP 注册工厂。下表列出真实主要命令和共享服务；工厂作为领域协调者保留，后续只替换标出的执行器。

| 工厂 | 现有业务与实际契约 | 外置判断 |
|---|---|---|
| [fs_indexer](../../src-tauri/src/plugins/fs_indexer/mod.rs) | FS_SCAN_DIRECTORY/FS_QUERY_INDEX/FS_LIST_CHILDREN/FS_WINDOWS_SEARCH，IndexUpdateService/IndexSnapshotService；目录根、分页和流式任务 | 不迁移。原生路径/增量索引和真实 watcher 共享；文件副本报告不能替代 |
| [fs_watcher](../../src-tauri/src/plugins/fs_watcher/mod.rs) | FS_WATCH_DIRECTORY/FS_UNWATCH_DIRECTORY，变更与 IndexUpdateService；存活租约 | 不迁移。需要真实路径/原生通知、长生命周期和积压合并，而非单次 Worker |
| [archive_vfs](../../src-tauri/src/plugins/archive_vfs/mod.rs) | ARCHIVE_LIST_ENTRIES/ArchiveStreamService，压缩包与内部条目 → 清单/字节流 | 不迁移现行 VFS。新压缩格式解析只在确有必要时考虑专属安全流契约；V1/V2 拿单个压缩包副本不能支持现行虚拟条目访问 |
| [thumb_generator](../../src-tauri/src/plugins/thumb_generator/mod.rs) | THUMB_REQUEST_BATCH/THUMB_CACHE/THUMB_SET_PRIORITY_VIEWPORT，缓存、优先队列、源修订 | 保留调度和 Windows 快路径；M1/M2 可接入已有外置静态格式提供方，按需求而不是替换整个生成器 |
| [project_intelligence](../../src-tauri/src/plugins/project_intelligence/mod.rs) | INTEL_ANALYZE_PROJECT/INTEL_SET_CONFIG/INTEL_GET_SNAPSHOT、IndexSnapshotService → 项目数据、版本/命名/视觉/序列推断 | 保留规则、快照、用户覆盖。只有独立纯计算具备沙盒数据输入、结构化结果及成本证据时考虑 M3 |
| [project_library](../../src-tauri/src/plugins/project_library/mod.rs) | LIBRARY_SCAN/EXTRACT/ARCHIVE/DRAG/EAGLE/TOOLS/PROGRESS → 归档清单、文件事务、ACL、分卷、恢复 | 不迁移。所有真实归档写入、锁/管理员、同步冲突处理及索引归当前所有者 |
| [tracedraw_bridge](../../src-tauri/src/plugins/tracedraw_bridge/mod.rs) | TRACEDRAW_TOOLS/PING/INSPECT/RUN_SCRIPT/EXPORT/PREVIEW_LAYOUT/BATCH_GENERATE，TraceDrawService | 保留已有工作流入口和应用/MCP 管理。M3 格式扫描，M4 纯文件生成；外置绝不直接获得通用 RUN_SCRIPT 或应用会话 |
| [review_pdf](../../src-tauri/src/plugins/review_pdf/mod.rs) | REVIEW_EXPORT_PDF、REVIEW_PROGRESS；有序路径与标题/方向/目录/尺寸/自动版本 → 合成 PDF；可选 TraceDrawService | M4 仅 `pdf_writer` 编码部分有独立发布价值；CDR 导图、缺页警告、文件发布、命名与进度仍宿主 |
| [order_pack](../../src-tauri/src/plugins/order_pack/mod.rs) | ORDER_INSPECT_FILE/EXECUTE_PACK/MCP_CONFIG，path 或 projectRoot/rows/recipient/outputSubdir → 物理尺寸、批次目录/manifest/zip/warnings | M1/M3 先只读检查；真实复制、标注副本及 ZIP 管理保留，不使用 V2 冒充打包器 |
| [asset_vault](../../src-tauri/src/plugins/asset_vault/mod.rs) | ASSET_VAULT_* 等列表/索引/分类/AI/文件变更 IPC；PublicArchiveVaultBridgeService、AssetThumbResolverService；SQLite 与源根管理 | M1/M2 媒体／显式只读报告入口，M3 模板/结构化读取；其余数据、迁移和治理保留；独立扩展不持数据库/密钥 |
| [extension_host](../../src-tauri/src/plugins/extension_host/mod.rs) | EXTENSION_HOST_* 安装/更新/启停/目录/报告/检查/后台/取消/模型，已有子实例与 Runtime | 保留唯一包宿主。不同类型能力在本宿主 Child 注册；禁止为工作室或新格式再建一个 EXE 插件平台 |

**不可外置的公共底座及其边界：** [core/services.rs](../../src-tauri/src/core/services.rs) 的 ArchiveStream、IndexUpdate/IndexSnapshot、TraceDraw、AssetMedia、PublicArchiveVaultBridge；[BridgeRegistry/EventBus](../../src-tauri/src/core/bridge.rs)；[配置宿主](../../src-tauri/src/core/plugin_config.rs)、[文件传输](../../src-tauri/src/core/transfer.rs)、[Windows Shell](../../src-tauri/src/core/shell_menu.rs)、[系统拖放](../../src-tauri/src/core/file_drag.rs)、[项目保存](../../src-tauri/src/core/workspace_publish.rs)。它们负责身份、授权、进程、事务、同步及发布；Worker 输入仅传完成本次业务所需的数据和宿主分配的副本/临时结果槽。继续遵循 [workspace-architecture](../workspace-architecture.md)。

## 四、独立包真实基础能力与边界

已查宿主 [package.rs](../../src-tauri/src/plugins/extension_host/package.rs)、[worker.rs](../../src-tauri/src/plugins/extension_host/worker.rs)、[actions.rs](../../src-tauri/src/plugins/extension_host/actions.rs)、[协议类型](../../src/shared/extensionHost.ts)、[子贡献](../../src/plugins/feature-extension-host/logic/mediaChild.ts)，对照独立仓库 [README](https://github.com/sinnyun/FileLane-Extensions)、[SDK](https://github.com/sinnyun/FileLane-Extensions/tree/main/sdk) 与 [各扩展源码](https://github.com/sinnyun/FileLane-Extensions/tree/main/extensions)。本次不改 SDK。独立仓库真实包复验见 [独立交付及恢复验收](extension-delivery-acceptance.md)；此轮独立包侧报告的 184/184 与宿主侧实际执行结果分开记录。

| 现有可用合同 | 可做 | 不可直接做 |
|---|---|---|
| V1 thumbnail/preview | 宿主分配单文件私有副本、指定 PNG 输出及尺寸 1–2048；PNG ≤32MiB | 不能返回 PDF、PSD、重新命名的真实文件或执行命令；无任意预览 HTML |
| V2 tool/inspector/background | 程序主动选择的 1–16 个本地普通文件、合计 ≤512MiB；报告 ≤64KiB、最多 128 项标量字段（string/number/boolean/null）；可有摘要 | 不能递归目录搜索、直接写原件、追加工作流行、通过 JSON 字符串偷传业务结果、自由参数/多角色输入、嵌套图和数据批量提交 |
| V3/V4 mesh preview | 宿主中性 FLMESH01/02，三角网格/纹理显示在宿主可信组件，具体限额由 SDK 和宿主校验 | 不是通用外部 UI/动画脚本/视频播放协议；不直接放行文件系统或联网依赖资源 |
| 后台规则 | 宿主对扩展能力配置 manual/interval/on_change，单次文件报告 | 不是 Worker 常驻服务、递归文件监听、项目级生产队列、后台 AI 向量索引和连续启动其他应用 |
| 包与执行 | 独立 schemaVersion 1，能力 kind 五类，protocolVersion 1–4；宿主 Worker 等待上限 15 秒；Windows Job 单进程，管理员模式拒绝；已验证包摘要与固定工作目录 | 不是系统安全沙箱，也不承诺子进程、MCP、凭据、独立 GUI、无限文件输入、检查点恢复。host 上限和每个 SDK/worker 的更严格上限都须满足（媒体 SDK 文档为 48MiB，而目前宿主先判断 512MiB，不能把后者当作该扩展保证） |

六个现有独立包的能力（不重新开发）：SVG、Netpbm、Text Lens、File Integrity、WAV Waveform、Model Preview。它们各有自己的 manifest/锁文件/验收与发布版本，继续在同一个 FileLane-Extensions 仓库分目录；新增普通能力符合已有协议时，不需要更改 catalog 格式或主程序协议。官方源码仓库远程发布入口仍沿 [在线扩展说明](../extension-host-online.md)，先发布独立版本资产再更新目录。

## 五、能力级迁移详细接口（只列真候选，不拍板全迁）

### M1-A：复用 File Integrity 校验，不替代原有高级工具

现有 [FileTools](../../src/core/file-tools/FileTools.tsx) 的 `hash` 调用 [core/file_tools.rs](../../src-tauri/src/core/file_tools.rs)；计算 SHA-256、SHA-512、CRC32，并检测文件大小/修改时间变化、支持进度和用户取消。现有独立 `file-integrity` 提供 SHA256、校验单比对、检查器和快照。两者语义相交但不等价。

- 原生 hash 保留为大文件/多算法/原路径真实身份的默认实现。共用现有入口与完整选区校验；外置加入的是用户明确选择的独立校验/比对，显示来源，不把两个菜单删并为同一个假能力。需要同语义替换时，先把算法/选区/结果和取消对齐。
- **输入/输出**：有序普通文件副本 → 文件标签、算法和 hash 标量；V2 已可以表达有限报告，File Integrity 的“两输入其中一个校验单”仍需自身与宿主校验，现 manifest 不描述 min/max/role。原始路径与选区所有权留在宿主，16 文件/512MiB 和响应字段数量不可静默截断。不把副本时间当原件版本。
- **验收**：1/2/16 文件、中文长路径、不同顺序/同名路径、无效校验单、文件在复制/执行中变化、>512MiB 和大文件原生回退；比较三类算法（仅在扩展明确都支持时）；报告只出现一次、取消后零晚到更新。源文件 SHA 不变。若普通原生 hash 更快或语义不全，不删除。

### M1-B：将已存在的印刷尺寸/DPI 解析作为独立专业格式能力

[order_pack/inspect.rs](../../src-tauri/src/plugins/order_pack/inspect.rs) 已读取 PSD/PSB 8BPS/8BIM DPI、PNG pHYs，其他可读栅格尺寸和默认 72 DPI；CDR 走另一个 TraceDrawService 分支。当前结果 `OrderInspectResult` 具有 widthPx/heightPx、dpiX/dpiY、widthMm/heightMm、pageCount、warning；原路径/exists/ext 由领域层返回。它是良好的纯只读能力候选。

- **M1**：在独立仓库实现同一格式解析算法的可显示 V2 inspector/report；输入单个明确的 PNG/PSD/PSB 或经现有算法验证的格式，输出带单位的数值与明确“读得／默认”解释。无需改主程序即可作为额外检查器/工具。**此阶段不代替 ORDER_INSPECT_FILE**。不要把报表展示 label 反向解析成下单物理尺寸；除非有专业新格式/独立升级收益，不重复维护同一逻辑。
- **M3**：当下单、属性或另一真实消费方确有共同结构化结果需求，再评估最小领域响应（现有 OrderInspectResult 中去除路径/exists 等宿主拥有字段，或经验证的中性格式结构）。类型化宽高/DPI/单位/默认来源和告警分开，可选字段/范围验证；V2 标量展示不是持久化契约。不要为这一项立刻公布通用 schema 解释器。
- **保留**：下单行、材质、数量、用户校正、输出和 CDR 分支。宿主真实文件尺寸/最后写入修订、扩展选择和写入点都不交给 Worker。
- **验收**：PSD/PSB/PNG 有无 DPI、无效块、极大尺寸、非正数、损坏文件、中文档名、默认 DPI 及实际历史结果逐字段一致/解释差异。另测试 CDR 没有 TraceDraw 时明确警告，不启动应用。新提供方切换后不得改用户已填写物理尺寸。

### M1-C / M2：媒体与内容解析只迁纯格式实现

[core/preview.rs](../../src-tauri/src/core/preview.rs) 现行首选直接读文件和 RustyFiles 的专业/嵌入缩略图、WIC、DC/Shell 快路径，另有 `BuiltinRasterDesignThumbProvider` 在 [core/services.rs](../../src-tauri/src/core/services.rs)。已有外置 SVG 与内置支持声明重叠；已有外置 3D、PNM/WAV 是独立新增能力，不要重写。

- **媒体**：保留 FileLane `thumb_generator`／asset vault `ThumbEngine` 的队列、缓存、源修订、颜色和提供方版本；只有格式解码函数属于扩展。有纯格式型新增需求，例如另一专业格式的自包含预览、解析器替代时，按 V1 模式输入单一文件副本/输出合法 PNG；V3/V4 只用于中性网格。系统缩略缓存、在线占位文件、真实 COM Shell 属性、QuickLook 不通过文件副本重算。PSD/RAW/PDF 的既有 Windows/rf_win 库优先保留，不为“可外置”改写成熟 fast path。
- **内容报告**：[core/file_tools/analysis.rs](../../src-tauri/src/core/file_tools/analysis.rs) 的文档预览可返回 HTML/Markdown 或大量文本（500,000 字符上限），图片 OCR 通过 `rf_win::ocr` 并限制 40MP/64MiB。V2 适合有限摘要/检查结果，不支持完整文档预览、带格式的内容、长 OCR 或 OCR 的布局框。宿主继续执行正常文档预览/系统 OCR。可在 M2 为另一识别实现提供显式普通文件报告；需要统一 OCR 全量结果才定义受限文本/结构化坐标契约，同时区分 Windows 语言包不可用与模型失败。不能以报告字符串注入任意 HTML/脚本。
- **验收**：每种候选单独准备自包含样本（真实格式、透明 PNG、损坏、尺寸边界、非支持依赖资源），在浏览/画布/资产库/焦点真实共享预览入口验证；禁用后恢复内置或无缩略图说明，不残留旧 provider 缓存。冷/热 thumbnail、批量可见列表、滚动/缩放延迟、CPU/内存/磁盘读取统计，并与基线在同机器同文件对比。已有快路径明显更快保持默认。V1–4 各旧包不受影响。

### M3-A：模板变量和文档结构化扫描（只读）

[public_archive.rs](../../src-tauri/src/core/public_archive.rs) 中 PUBLIC_ARCHIVE_INSPECT_FILE 的路径/scanTemplate 与 `TemplateSlotDescriptor`，由 [core/tdraw.rs](../../src-tauri/src/core/tdraw.rs) 读取 JSON/gzip、动态字段、样式组；CDR 通过可选 TraceDrawService。已有较完整的 [历史 TraceDraw 试点草案](../tracedraw/extension-pilot.md) 可复用扫描语义和样本，不是新的全项目方案。

- **输入/输出**：一个 .tdraw 的只读副本；结构化、有序、可重复的变量（key/kind/label/pageIndex/layerName/defaultValue 等）与扫描告警。原始文件名/真实路径、存在性、保存是否写入资产/编辑器由原调用方负责。业务返回不能塞入 V2 文本字段；当前协议不足，不得假作已经支持。只在 M1/M2 验收后审核专属最小版本化扫描请求，复用既有 Child/取消/校验，宿主拒绝非法字段、超长/超限 gzip 和未知响应。不得让扫描触发 MCP、模板生成、目录创建或写数据库。
- **保留**：无外置包时使用现有本地扫描，选用外置后失败明确告警、用户显式重试内置。用户的动态变量、重复出现同名变量、不同页层、原顺序和已保存映射不因迁移改变。
- **验收**：桌卡、邀请函、展签等不同变量真 fixture（包含图像/文本/颜色时使用已有语义），无字段正常空与扫描失败区分；重复字段、缺页/压缩炸弹、中文路径及母版 SHA、保存和重启、启停/更新期间晚到结果。从资产库扫描、工作室选模版两个真实调用方验证行为一致；原 CDR/PSD 工作流保持可用。

### M3-B：项目规则或 AI 计算仅保留备选，不在近期动数据库

项目智能已有 [normalize/parser/rules/sequence/stale/visual](../../src-tauri/src/plugins/project_intelligence/)；真实输入是索引快照、规则配置、文件关系/用户覆盖等，输出项目域快照。资产库 AI 已有 [native AI](../../src-tauri/src/plugins/asset_vault/ai/) 的模型与索引任务，以及 [资产库 AI 文档](../asset-vault-ai.md)、[检索评估](../vault-search-evaluation.md)。AI 中图像/文本向量模型、本地端点/钥匙、治理词表、人工标记、自动索引开关与回滚不是普通 V2 文件报告。

- 未来最可拆的仅纯单文件自然描述、确定性文件名规则、相似度或格式字段算法；必须先证明第二种实现或独立发布收益；输入严格有限、无 DB/全量根/用户秘钥，输出稳定可校验的业务结构，由原业务服务审核后写库。嵌入向量是模型维度/版本命名空间，不是报告的自由标签数组。
- Eagle 源目录/重新定位/数据库的索引写入和元数据关系继续原样；外置可为相应本地文件提供普通媒体/检查报告，不能接替迁移或直接改 Eagle 元数据。项目规则快照的手动交付和关系覆盖保持权威。
- **前置门槛**：基准同一数据集上的分类/搜索、人工标签保护与 关闭自动索引，断开/切换模型不污染向量缓存；AI 自测用合成夹具，默认禁联网、新数据不默认送外部进程，不允许混用不同向量空间。没有收益、可靠测试和数据边界就不迁。

### M4：生产写入型执行器不是“多一个 V2 工具”

| 候选 | 真实输入与结果 | 分离点及当前欠缺 |
|---|---|---|
| [review_pdf/pdf_writer.rs](../../src-tauri/src/plugins/review_pdf/pdf_writer.rs) | 当前 REVIEW_EXPORT_PDF 包含原始页路径、有序页标题、方向、目标尺寸上限/版本；需要成功 PDF 和真实页数/大小/警告 | 解码/CDR 导图等依赖由现有 review 预处理；可把已解析的页副本 + 编码参数 → 宿主指定临时 PDF 和结构化验证报告的纯函数单独交付。V2 无 PDF 产物/显式参数，16文件/15秒也不足；不要用 V1 preview 假装导出 PDF |
| [tracedraw_bridge/batch.rs](../../src-tauri/src/plugins/tracedraw_bridge/batch.rs) 与 [core/tdraw.rs](../../src-tauri/src/core/tdraw.rs) 纯生成 | 现有 BatchGenerateRequest 含 projectRoot 或 standaloneOutputDir、batchFileName、目录、模板/行变量、grid；返回每行成功/路径/错误与计数 | 仅纯 JSON/gzip 母版复制、拼版、变量替换输出到私有暂存。工作室动态表、预览、结果命名、真实目录创建、提交和项目登记留宿主。支持用户已在使用的单页多人卡片和独立无项目输出，不退回固定表格 |
| [order_pack/packer.rs](../../src-tauri/src/plugins/order_pack/packer.rs) | projectRoot、outputSubdir、recipient、batchName、rows、createZip；真实批次目录、复制文件数、manifest、zip、warnings | 不脱离领域事务。可在 M4 之后审查只处理单个安全副本的标注执行器；真正选择来源、批次目录、复制、归档和撤销仍为宿主。对 CDR 的脚本依赖仍需应用信任/隔离审查 |

**若用户另行批准 M4**：先明确哪个现有输出流程缺少独立更新能力，保留现有业务接口；仅为该具体产物制定最小请求/响应：输入角色和大小、只读快照、有限参数、最大输出量/数、生效版本、目标由宿主生成；Worker 只写私有暂存，宿主校验类型、实际结果/完整性、路径无逃逸、结果实例、取消及源修订，用户明确目录和冲突处理后由业务原有提交路径发布，禁止 Worker 自行选择最终目录、覆盖、删除或批量跨盘移动。取消前后、原子发布前后、同名竞争、磁盘满、锁/只读、更新与重试、部分生成失败及回滚由真实临时目录、额外大数据与异常 fixture 验证。完成前继续走现有内置生产路径。

不要预先制定“万能输出 V5”，也不要放宽目录/进程/时间限额给所有旧包。TraceDraw/MCP 会话和跨页的 open→document_info→export 顺序现有隔离风险需领域逐任务控制；不能仅把旧 bridge 包进普通 Worker。未经明确安全评审，第三方 EXE 不应得到执行任意脚本或控制协作软件的能力。

## 六、其他共享文件工具归属（不是遗漏的程序插件）

现有文件工具面板共有 14 项内置操作（[源码](../../src/core/file-tools/FileTools.tsx) 与 [原生分发](../../src-tauri/src/core/file_tools.rs)）。除前述 hash/preview/OCR，以下仍应保留 FileLane 或 Windows 真实语义；共享贡献入口统一不强迫重写每个实现：

| 工具 | 建议 |
|---|---|
| 详细属性、文件占用 | 真实路径的 Win32/Shell 属性、打开方式、ACL、云盘占位、实际文件锁需要 Windows 宿主；独立检查器只能补充格式内部字段 |
| 目录大小、空间分布 | 原生目录访问、跳过重解析点、取消和范围控制；V2 不接目录 |
| 对比、查重 | 当前目录扫描/逐文件比较、文件大小/内容/真实条目，重复项可能跨选区；小文件完整性报告不替代目录对比、资产库原生去重和删除 |
| 批量改名、自动整理 | 计划/确认/真实文件写事务、冲突和引用同步；保留内核写入，未来可考虑只读“建议规则”而非 Worker 执行移动 |
| 回收站、中断传输、Everything | Windows 全局系统状态、恢复、宿主 transfer 日志/进度、外部索引服务；无文件副本能代表这些能力 |

普通拖放、系统右键、Windows 文件复制/移动/重命名/删除、剪贴板、管理员/UAC、文件夹同步、目录树、共享悬浮面板、启动器和软件更新均不迁成功能扩展。

## 七、落地实施、门槛和可回退路径（仍待用户决定）

| 阶段 | 小范围可交付证据 | 通过后才做 | 不通过 |
|---|---|---|---|
| M0：准备 | 对照统一设置的实际状态、内置及包启停归属、真实选区和菜单/面板一致性。记录 baseline 提供方、测试素材 hash 和现有输出。用已有两个来源样本而非新系统 | 固定第一个具体能力、测试目录、已有 IPC 与领域输出 | 继续宿主修复，不启动业务迁移 |
| M1：不改协议的首个样本 | M1-A 对齐 SHA256 路径；M1-B 优先做只读检查器；真实 Windows Worker、4工作区中的合法入口和拒绝场景、旧路径可用 | 独立扩展的新版本按既有仓库规则发布（另行授权）/配置选择新实现 | 仅取消此次新增贡献，内置继续用；不删业务文件，不迁移数据库 |
| M2：另一真实格式 | 同一现有 Media/Tool/Inspector 契约能支持第二种实现；对真实样本记录冷/热/批量开销，证明收益；V1/V2/V3/V4 旧 ZIP 回归 | 按实际收益继续分离单个格式实现 | 无收益则保留内置，修复特定提供方或禁用该选择，不全清缓存 |
| M3：确有两真实消费者的结构数据 | 对现有业务类型做快照与契约测试，确认 V2 不足。只有必要时升级对应端点和 SDK；新能力未支持的旧宿主继续读旧目录/包，升级、卸载、降级可恢复 | 用户审批后迁移该项读取算法，不迁业务域状态 | 维持原类型和内置路径，撤回本次接口/单项包 |
| M4：纯产物（独立审核） | 真实源/目标授权、临时输出校验、任务终态/取消/失败、原件 SHA 未改、同名/跨进程/锁/异常恢复及旧路径对照 | 仅放行一个已验证产物类型，复用业务发布 | 停用候选恢复旧路径；已提交产物由原业务记录保留，绝不自动删源 |
| M5：是否下线内置执行器 | 用户实际日常使用期、可用性/性能/资源与兼容验收完成；源代码调用清单为零或有明确保留调用；启停及回退能重建旧行为 | 逐项、单独提交、征得确认后清理冗余执行器。工作区和数据不删除 | 保留旧实现作为长期内置后备，而不是为追求“迁完”牺牲可用性 |

### 共同验收与兼容发布检查表

1. **单一入口**：同一业务使用原 Cordis 服务/贡献槽（FileToolSlot、AssetMedia、现有 workspace slot、共享文件视图、TaskService）。内置与独立只共享真实业务合同，不把 package 和 frontend/backend 三种身份合并；同名不同来源不自动覆盖。设置不成为新的操作工作台。
2. **旧门禁**：`bun run guard:plugins`、`bun run typecheck`；配置和生命周期遵循 [roadmap](roadmap.md) 的现行门禁；扩展真实模式/运行测试见 [插件宿主验收](../extension-host-acceptance.md)、[清单恢复](extension-index-recovery.md)、[任务执行](task-execution-acceptance.md)、[生命周期验收](plugin-lifecycle-acceptance.md)；仓库中的 [extension_host_modes.rs](../../src-tauri/tests/extension_host_modes.rs)、[extension_host_runtime.rs](../../src-tauri/tests/extension_host_runtime.rs)、[extension_model_runtime.rs](../../src-tauri/tests/extension_model_runtime.rs) 供选择性原生回归。
3. **能力测试**：原始项目 checkout 中的定向 fixture 先以基线实现生产期望；独立仓库各扩展自己的 `acceptance.py` 与 `scripts/check_packages.py` 验真 ZIP、Worker 输出；主程序真实临时目录 IPC 验生命周期、权限/损坏/超时，真实界面交互另给证据。静态守卫／模拟 IPC／Windows 原生／实际桌面四种测试不混报，未测试标注。生产数据、真实 AppData、焦点项目、原件不用于迁移试验。
4. **性能门槛**：每一候选独立记录首次请求/热缓存/禁用/闲置/批量/停启次数的时间、P50/P95、内存/CPU/磁盘、Worker 数和结果等；必须有实际收益（独立迭代或者性能/能力）且不引入无法解释的日常体验下降。常见 1K/5K 画布不受格式 Worker 拖累。此前 [模型缩略图基准](../extension-model-thumbnail-tier-official-benchmark.json) 是该格式证据，不外推为其他业务性能。
5. **失败处理**：能力不可用在原入口解释；显式选择新实现失败或取消后不自动启动第二次，不以空结果覆盖旧数据。程序管理员模式禁止 Worker 时保留可用的内置功能；能力停用立即撤销贡献/新请求，晚出结果不改新实例。后台只允许用户配置的单次快照、不开默认自动执行。
6. **包兼容**：schemaVersion 1 目前严格解析，不能直接向旧宿主/目录加未知 kind 或字段。新增协议必须先验证老目录/旧包与新版共存、已安装版本升级失败保留原安装、降级有安全读写路径、旧宿主不误装新版包。官方只有发布成功并校验 SHA/尺寸后才更新单一目录；扩展版本与应用版本独立，不因一个扩展改动重建全部。包真实来源未知就如实展示，不按自报名认官方。受管应用仍独立于包安装/卸载。
7. **提交与回退**：各批准阶段独立 Git 提交并保留旧开关、原产物、已验证 config/载入状态。未收到后续实施和推送授权前只保留本规划；不要先移动文件目录、删旧包、更改用户真实设置或触发 GitHub 构建。

## 八、请用户先审阅的选择

建议确认 **M1**（两类轻量只读能力）后执行。第一个实现推荐专业文件尺寸/DPI 的细小独立报告，使用现有扩展 SDK，不需要改主程序输入协议；同时对齐已安装文件校验/媒体的共用入口，不重复开发功能。随后根据实测便利性与性能，决定哪些专业格式需要真正独立提供方、是否进入结构化读取。生成／输出等高风险领域先保留。这样最终用户可以独立安装、启停、更新改动快的插件，而 FileLane 的底层文件操作、主工作区和数据一份不丢。
