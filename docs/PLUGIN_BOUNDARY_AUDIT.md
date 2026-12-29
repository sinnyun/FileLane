# FileLane 插件职责审查

> **历史资料（对应原方案/当时阶段，不是现行功能清单）。** 已按 0.1.3 归类至 [历史索引](history/README.md)，原始过程和验收结论保留。旧轨道/泳道已归档；当前实际功能、界面与代码以 [现行文档中心](README.md)、[功能手册](CURRENT_FEATURES.md) 和 [架构索引](ARCHITECTURE_CURRENT.md) 为准。

## 本次落地范围

以下审查正文记录 2e7f788 时的情况。当前实现已完成前端宿主 P0 和扩展接口 P1，物料看板已提取为独立插件并[归档](../archive/material-tracks/README.md)，不再参与自动发现。Rust 后端工厂和配置结构未变。

### 内置插件接入

1. 在 src/plugins 下遵循现有插件目录规范。index.ts 默认导出 FrontendPluginDefinition，保留需要的具名导出。registry.ts 通过 Vite import.meta.glob 在构建时发现入口，拒绝重复 ID 或无效入口。模块顶层只定义插件。启用开关控制 apply，不会阻止模块加载。
2. 使用 inject 声明服务名。数组项为必需服务，字典项可设 required 为 false。用 ctx.set 发布实例。不要依赖目录顺序或插件 ID 排序。可选协作需要自动启停时，使用 ctx.inject 子作用域，参见 ui-inspector/index.ts。
3. 在所属作用域内用 ctx.effect 注册可清理资源。异步初始化可返回 Promise<void>。计时器、DOM 监听器和异步请求需要在卸载时释放或取消。同步返回清理函数的旧插件仍由宿主转为作用域 effect。
4. 插件管理界面区分启用意愿和实际运行情况。依赖不存在时列出等待的服务名。互相等待的插件保持挂起，不强行启动，也不自动打开用户已经关闭的提供方。未做静态依赖环推断。
5. 现有插件 ID 和默认开关保留。宿主读取原有配置，串行保存前端开关。Tauri WebView 使用 Cordis 核心运行时和 Vite 内置发现，不支持从磁盘运行时安装 Node 包。

### 新扩展接口

| 入口 | 行为 | 实例 |
|---|---|---|
| ctx.ui.registerCanvasView | 注册可切换的画布内容，showOverlays 控制是否继续显示宿主覆盖层。selectCanvasView 传空字符串返回默认引擎，卸载活动视图自动回退 | src/core/__tests__/cordis-runtime.test.ts 中的画布切换测试 |
| ctx.ui.registerCommand | 注册命令和可选的键盘匹配函数。executeCommand 供工具栏或菜单复用 | feature-photowall 的搜索入口 |
| ctx.inspectorFields.register | 在检查器可用时贡献单选属性字段，由子作用域释放 | 原阶段字段已归档 |

回归入口为 bun run test:web 和 bun run build。专项测试位于 src/core/__tests__/cordis-runtime.test.ts。

## 插件架构门禁

运行 `bun run guard:plugins` 可单独检查边界。标准 `bun run build` 先执行门禁，Tauri 的 beforeBuildCommand 沿用同一路径。完整前端测试也包含这些用例。GitHub Actions 在 push 和 pull_request 时运行门禁与类型检查。需要在远端配置必需检查才能阻止合并。直接运行 Vite 或单独执行 tsc 不会触发整套门禁。

- `src/core/__tests__/architecture-guard.test.ts` 检查目录标准、跨插件引用、渲染器和 Bridge 边界以及 Rust 宿主约束。
- `src/core/__tests__/cordis-guard.test.ts` 遍历生产源码语法树，检查根上下文、宿主注册入口、手工调用、依赖声明、插件导入和全局快捷键。新增全局快捷键通过 registerCommand 提供。既有弹窗和画布监听器按文件、回调及次数保留，迁移时同步缩减名单。全局圆角样式保留原加载顺序。
- `src/core/__tests__/cordis-runtime.test.ts` 对照实际目录、默认导出、插件 ID、分类和注册结果，验证依赖等待、服务恢复、禁用清理、配置恢复与逆序启用。空依赖也需写 inject: []。新增能力通过服务名接入，避免依赖具体插件 ID。
- 静态规则覆盖常见直接调用和字面量路径，无法推断所有运行时别名或自行实现的业务逻辑。审查时仍需确认功能具有明确的插件归属。发现违规应修复接入方式，并添加相应回归测试。

## 改造前的审查记录

基线为 main 的 2e7f788，对应本地标签 archive/material-tracks-2e7f788。本文是静态审查和迁移建议。所有路径相对仓库根目录，插件短名相对 src/plugins。建议名称均未创建。

审查覆盖 src/plugins/registry.ts 注册的 19 个前端插件、应用入口、内核、浏览器和画布的主要调用路径，以及 src-tauri/src/lib.rs 的六个后端工厂和部分宿主命令。图索引报告前后端均有缺口，因此以源码注册点和消费者为依据。未运行桌面端启停测试，未逐条验证 Rust 命令和所有异步清理逻辑。

判断依据是某项能力能否独立关闭、替换或复用，以及是否拥有自己的状态和入口。同一数据的多个展示组件可以属于同一插件。使用其他插件公开的服务是正常协作，问题在于消费者自行决定提供方的业务规则、复制其私有接口，或绕过其开关。

## P0 先解决影响重构的宿主问题

| 证据 | 影响 | 最小修正 |
|---|---|---|
| src/core/kernel/kernel.ts:163–174、216–232、268 起 | 未注册的依赖跳过检查。停用只处理目标记录。递归激活缺少当前访问链保护。自定义清理抛错时可能跳过 fiber.dispose | 按文末 Cordis 复核方案声明服务依赖，允许等待与恢复，并展示缺失和循环诊断。当前内置 manifest 未见显式 dependencies 声明，属于新增拆分前的预防项 |
| src/App.tsx:2–6、49–57、108–128，workspace-library/index.ts:21，src/core/services/workspace.service.ts:29 | 资料库注册了独立工作区，App 检查启用后仍直接渲染指定组件。新增工作区还要改 App。浏览器也是直接挂载 | 让标题栏和独立工作区容器消费同一注册表。保留画布引擎与全窗口工作区的区别。通过导航请求传递路径，卸载活动页时回退到可用页 |
| workspace-reactflow/logic/services.ts:179–275 | 工作区手写了容器、关系卡、交互模式、血缘、阶段、智能分析六组服务的局部类型。可选读取降低了硬依赖，但接口演进容易失配 | 将最小公共契约置于共享类型模块。按实际需求增加视图、节点装饰、详情区和操作扩展点。提供方退出时通知消费者重新读取，避免缓存旧对象 |
| workspace-reactflow/components/ReactFlowWorkspace.tsx:1303、1383、1394、1444 | 宿主按 tracks 切换控件、图例及空状态。仅移动看板组件仍会留下模式分支 | 提供可注册的画布视图，声明内容、工具栏、空状态和默认控件可见性。宿主只维护当前视图 ID 和默认空间视图，视图卸载时回退 |

## 第一批拆分：项目智能与轨道

当前 feature-project-intelligence 的 manifest 主要描述规则和折叠，但 index.ts 已承担下列职责。建议保留原插件 ID 作为分析提供方，以免现有设置失效。

| 归属建议 | 迁移内容与证据 |
|---|---|
| 保留 feature-project-intelligence | 快照、分析任务、规则、文件状态、推断关系确认与驳回、物料归属和别名写入。见 index.ts:139–200、252、336–469。先维持单一写入方，规则表单和分析结果可留在这里 |
| 新建 feature-material-tracks，最优先 | components/MaterialTrackBoard.tsx、专属样式、FoldModeToolbarButton.tsx:72 的看板按钮、ProjectCanvasLayer.tsx:57、268 的看板分支和 index.ts:214–244、764 的模式与菜单。只依赖物料读接口。宿主管理视图切换，插件管理看板筛选和局部状态。精简按钮留给折叠功能 |
| 新建 feature-version-folding | index.ts:255–294 的展开、分离、折叠状态，版本栈浮层和画布折叠呈现。分析负责算出分组。VersionStackPeekPopover.tsx:10 复用了看板 CSS，先拆出共享样式。不要连同整个 ProjectCanvasLayer 一起搬走 |
| 新建 feature-material-review | 收纳物料详情、进度、聚焦和成员编辑入口。index.ts:135、295–305 与 feature-lineage-tracker/components/BottomLineagePanel.tsx:135 表明分析 API 直接返回 React 节点。改为详情区注册，血缘面板只提供插槽。VersionStackPeekPopover.tsx:59 对血缘面板的调用改为可选导航命令 |
| 新建 feature-delivery | DeliveryModal.tsx、index.ts:494 起的对话框状态以及 770 起的发出和客户确认入口。通过领域命令读写记录，停用保留历史。若确认只服务于物料详情且无需单独开关，先落为 review 子模块即可 |

特别注意 workspace-reactflow/components/useWorkspaceActions.ts:501、788 起还涉及加入物料和折叠查询。把业务动作交给物料插件，画布提供拖放目标和选区。不要误删与轨道无关的分析能力。

**归档更新**　物料看板、阶段泳道和旧容器按轨道排列均已归档。新文件夹工作台独立保留。详见[画布轨道归档](../archive/canvas-tracks/README.md)。

## 第二批拆分：工作区与工具

| 当前归属及证据 | 建议 |
|---|---|
| src/core/browser-workspace/components/BrowserWorkspace.tsx，src/App.tsx:108 | 抽出 workspace-browser，拥有标签页、双栏、Miller 列、浏览器菜单和导航状态。src/core/file-browser 中通用列表组件可作为共享 UI。若浏览器必须常驻则声明为默认工作区并保留回退页 |
| src/core/file-tools/FileTools.tsx:9–24，BrowserWorkspace.tsx:745，src-tauri/src/core/host.rs:175 | 14 个工具集中在同一入口。先提供选区工具注册接口，再分三组。文件分析包含大小、校验、比较、查重和空间分布。批量整理包含改名、整理。OCR 与 Everything 分别作为可选适配器，因其平台依赖不同。文档预览复用预览服务。属性、占用、回收站和中断传输保留在文件操作模块，传输恢复不能依赖工具面板存活 |
| feature-photowall/index.ts:143–206 | 独立 feature-search 管理搜索、快捷键和弹窗。文件夹导入归导入命令，可供浏览器与画布复用。网格和瀑布流作为布局策略注册。若无照片墙专属交互，迁移后退役原入口并映射旧配置 |
| workspace-library/index.ts:13，components/LibraryWorkspace.tsx:867、976 | 资料库保留索引、集合、归档记录和进度显示。外部归档工具管理与缩略图修复可独立为维护扩展，优先提取内部模块，出现独立启停或复用需求再注册插件 |
| ui-quicklook/index.ts:27–62，workspace-reactflow/index.ts:18–36，BrowserWorkspace.tsx:258–280，feature-web-host-bridge/index.ts | 合并入口到现有 ui-quicklook。画布右键和浏览器直接打开预览的路径未统一经过该插件。明确开关作用域，如只控制画布则保留浏览器入口并改清楚名称。原生窗口和 Web 弹层保留平台实现，避免再建第二个预览插件 |

## 其余插件逐项处置

| 插件 | 建议边界 |
|---|---|
| feature-flow-assist | index.ts:20–68 同时安装快捷键、验证、对齐和基本编辑菜单。基本编辑交给画布命令层，辅助线和吸附可独立为 feature-alignment。连线规则走已有验证器 |
| feature-auto-layout | 保留布局提供方，承接网格、瀑布流等策略的发现与选择。各策略无需各建插件 |
| feature-folder-container | 保留折叠和代理连线，已移出轨道排列 |
| feature-branch | 从已归档的阶段工作流中保留创建分支菜单 |
| ui-inspector | 保留通用选择与属性编辑，stage 等领域字段通过字段注册贡献。停用工作流时保留原始元数据 |
| feature-lineage-tracker | 保留血缘图及推断结果合并。logic/intelMerge.ts:49 的分析读取为可选，缺失时展示已有关系 |
| feature-file-relation-card | 保留卡片、端口、验证器和侧栏。通过节点渲染注册接入，避免宿主解释卡片内部模型 |
| feature-canvas-profile | 保留交互模式和连线释放行为。通过交互策略服务提供能力，暂不按每个模式拆插件 |
| feature-layer-gizmo、feature-lod-scheduler | 分别保留操作控件和可见性调度。渲染优化、拖拽同步等继续留在渲染器内部 |
| feature-web-host-bridge | 保留浏览器环境适配。平台支持与否由适配器报告，业务菜单由功能插件决定 |
| ui-dialogs、ui-settings、ui-theme | 保留现有边界。通用弹窗、设置容器和主题各自独立。业务专属表单跟随提供方注册并释放 |

## 后端与迁移验收

src-tauri/src/lib.rs:41 起已按 Cargo 特性注册 fs_indexer、fs_watcher、archive_vfs、thumb_generator、project_intelligence、project_library。建议维持六个工厂。前端展示拆分无需新增 Rust 工厂。host.rs:175 的文件工具为宿主直接注册，若未来要求可裁剪，再按工具组拆命令并报告能力。隐藏前端入口不能保证后端命令不可用。host.rs:321、347 的版本检查和发布保持统一，避免多个插件分别保存项目。

建议按以下顺序交付，每步可单独回退。

1. 补内核缺失依赖、循环、停用、清理异常测试。为旧版看板记录切换、空项目、精简、版本栈与布局行为。基于 src/plugins/__tests__/project-intelligence.test.ts 和 canvas-acceptance-regression.test.ts 增补。
2. 增加画布视图注册和回退，先用旧看板验证。停用看板后按钮、菜单、图层和订阅一同消失，空间视图可继续编辑。重新启用三次无重复入口。分析关闭时显示不可用原因或回退，恢复后无需重新加载项目。
3. 验证旧项目的物料归属、发出记录、版本折叠和文件夹工作台。旧轨道控制不再加载。
4. 逐步分离折叠、详情和交付。分别停用分析、血缘、详情，验证无空白面板、过期回调和数据丢失。服务不可用时禁用写入口。
5. 独立推进工作区注册、预览、搜索和工具迁移。验证禁用资料库时切换回可用工作区，浏览路径和未保存项目不丢失。分别在 Web 与 Tauri 检查入口和后端能力。迁移旧插件开关时尊重用户原先的禁用选择。

## Cordis 复核与修订

本节细化 P0 的生命周期整改。以 bun.lock 和实际安装的 cordis 3.18.1、@cordisjs/core 3.18.1、@cordisjs/loader 0.13.1 为准。上游主分支的生命周期实现可能不同。

### 现状和职责

- src/plugins/registry.ts 手工枚举 19 个内置插件。src/core/kernel/kernel.ts 的 topologicalSort 读取 manifest.dependencies，当前内置插件未声明该字段，排序实际沿用登记顺序。activateRecord 再递归按插件 ID 激活。包装器把所有插件的 inject 固定为相同的六项基础服务，Cordis 看不到真实的插件间依赖。
- 已使用 ctx.plugin、ctx.effect 和服务注册机制，应保留。当前 boot 未见 ctx.start()，dispose 未见 ctx.stop()。普通 apply 仍能执行，但依赖 ready 的扩展（含 loader）需要完整启动。接入根生命周期时检查 src/App.tsx 的 effect 清理与再次挂载，避免在已重置的根上下文上复用失效服务。
- node_modules/@cordisjs/core/lib/index.mjs:413–432、520–532、627–681、819–859 显示必需服务变化会触发 reset 和 start。依赖满足后才执行，提供方退出时释放消费者作用域内的副作用，服务恢复后重新执行。可选服务变化不会走同一重启路径。不要把此机制理解为生成一份静态拓扑表。强依赖环和缺失服务可能持续等待，诊断可另做，避免再实现调度器。
- 启用意愿、运行状态和业务就绪度分开。服务实例存在不代表分析完成。可选血缘增强应使用可释放的订阅或 ctx.inject 子作用域。轨道插件依赖稳定的物料查询服务，分析结果为空时仍应能展示空状态。
- 现有 apply 返回清理函数由 kernel 单独保存。改用插件上下文的 effect 接管同步清理，避免服务重置时遗漏或重复释放。异步任务单独处理取消和过期结果。不要假定 3.18.1 会自动调用 apply 返回的任意函数或等待所有清理完成。

### 官方 loader 的适用范围

本机 loader 的 package.json 区分 node 与 default 入口。src/config/entry.ts 按配置的 name 导入插件，支持 disabled 和更新。src/config/import.ts 查找和读取配置文件，并非扫描所有前端源码目录。src/loader.ts 的 start 使用 process.cwd()。默认入口也引用 node:path、node:fs/promises 等 Node 能力。Vite 可以打包，运行时仍需相应环境。

建议内置模块沿用 Vite 编译期发现。优先用 import.meta.glob 匹配一级插件的约定入口，统一导出、检查 ID 冲突、排除测试，首轮维持同步导入避免改变初始化时序。保留原插件 ID 和现有前后端配置文件。启停交给 Cordis，应用只保留目录、配置、状态展示和错误诊断。不为 loader 单独引入 Node 进程。已有 Node 宿主或以后确需运行时安装外部包时再评估官方 NodeLoader。Rust 后端保持独立。

### 本地验证记录

1. 在 Node 中先注册依赖 example 的消费者，后注册提供方，撤销并重新注册。依次观察到等待、启动、清理、再次启动。撤销后本次采样中 fork.status 和 runtime.status 仍为 ACTIVE。显示状态须结合必需服务是否可用、作用域活动标志和错误。
2. 在非 reusable 插件 apply 主动抛错，得到 fork.status 为 ACTIVE、runtime.status 为 FAILED。当前内核在 ctx.plugin 返回后直接把 active 置真，try/catch 无法覆盖这个失败路径。
3. 用 Vite 内存构建 Cordis Context 和官方 Loader，在未提供 Node 全局对象的 VM 中执行 ctx.start()。Loader.start 报 process is not defined。该验证模拟浏览器约束，未在真实 Tauri 窗口执行。

### 最小迁移顺序

先用测试固定乱序注册、服务撤销恢复、启动失败、可选服务缺失、重复挂载、配置恢复六组行为。随后开放每插件 inject，用一个消费者验证完整生命周期。逐步撤掉重复排序和手工清理，兼容已有插件管理界面。最后替换手写目录并对比 19 个 ID、默认开关与菜单顺序。注册顺序不能代替菜单显示顺序。

参考 [Cordis 官方源码](https://github.com/cordiverse/cordis)、[Vite 模块匹配文档](https://vite.dev/guide/features.html#glob-import)。具体行为以以上本地版本源码和实验为准。
