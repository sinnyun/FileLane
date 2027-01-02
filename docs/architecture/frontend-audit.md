# 前端架构审计：从插件开关到工作区交互

**审计基线：2027-01-02，FileLane `59c8ee1` 加本轮接续的未提交改动。** 范围为 React/TypeScript 内核、公共服务、工作区、事件和独立包的前端适配。查验的是本地安装的 Cordis **3.18.1**，不是把其它版本的设计直接套在现有程序上。这里没有迁移业务、增加 SDK 或运行真实用户项目。

## 先看结果

- **继续使用一个 Cordis 根。** 已经存在「同一能力、不同交付」的可工作路径；内置工具和独立包各自注册到同一个工具槽，工作区不需要再问安装来源。统一用户入口，并不代表把原生 Worker 放入 WebView 或让所有插件共用一个真假开关。
- **第一批工作应当修契约而非建服务。** 目前有两个可复验的缺口：四种实际生产的进度消息被桥丢弃；前、后端插件开关交错保存会使已关闭的后端恢复为开启状态。这是两类问题、五个验收用例，不是五套架构。
- **原始审计阶段不是“全部通过”。** [新增检查](../../src/core/__tests__/cordis-frontend-contract.test.ts) 的常规模式 **13 通过、5 跳过**；严格模式 **13 通过、5 失败**。当时已知红灯和放行条件见下；后续实际修复和回归见第 6 节。工作区、设置和媒体继续使用既有服务。

## 1. 真实装配与状态归属

| 边界 | 当前代码与归属 | 新功能应如何接入 |
|---|---|---|
| 应用根、发现、启动 | [App](../../src/App.tsx) → [静态发现](../../src/plugins/registry.ts) → [FrontendKernel](../../src/core/kernel/kernel.ts)。本次有 29 个内置入口；`import.meta.glob` 采用 eager，导入入口不等于运行了插件的 apply。内核建根并一次配置 9 个宿主服务。 | 随主程序交付的功能按现有清单注册；独立安装的包不加入 Vite 自动发现。把“未启用”表述为未激活副作用，不假定安装体积/启动时模块导入成本为零；如要分包先拿同版本冷启动数据。 |
| 运行状态、依赖、清理 | [插件类型](../../src/core/kernel/types.ts)、内核的 registerPlugin / mount / describe / dispose：申明 inject，Cordis 挂起等待、依赖恢复后重启；启用意愿、缺依赖、激活失败是不同维度。bootEpoch 防止迟到的启动结果复活旧根。 | 动态资源在实际拥有者的 `ctx.effect`/React effect 中回收；不能通过“UI 看起来开着”宣布 Worker 已运行。不得添加第二个根容器或靠扫描状态重新实现依赖排序。 |
| UI 和命令 | [UIService](../../src/core/services/ui.service.ts) 持有工作区贡献、设置、菜单、命令及快捷键等，订阅其快照；[WorkspaceScope](../../src/core/shell/WorkspaceScope.tsx) 只给活动工作区挂载贡献，[WorkspaceFrame](../../src/core/shell/WorkspaceFrame.tsx) 组织同一套区域。GlobalLayers 统一提供应用级浮层。 | 根据作用域注册一次。工作区切走可保留页面状态，但其区域贡献不必保持活动；嵌入文件浏览时屏蔽外层贡献。不要为新包复制面板宿主、工作区外壳或整套快捷键监听。 |
| 工作区和画布 | [WorkspaceService](../../src/core/services/workspace.service.ts) 管理引擎与回退、记忆首选引擎；App 管理顶层当前/已访问页面，两者不是重复状态。[StateService](../../src/core/services/state.service.ts) 管当前画布、选区、视口并区分订阅频率；[projectStore](../../src/core/shell/projectStore.ts) 为项目列表/文档介质提供适配。 | 内容变更走已有画布/项目保存路径；区域按钮读上下文，其自身状态不做新的画布真值。工作区的选中项与“所选引擎”不互相覆盖。 |
| 弹层、文件与媒体 | [FloatingPanelService](../../src/core/floating-panel/service.ts) 管面板几何；[AssetMediaService](../../src/core/services/assetMedia.service.ts) 管预览、缩略、检查器和解析提供方；[文件工具动作](../../src/core/file-tools/fileExtensionActions.ts) 检查文件/路径、后缀和选择范围；[ExtensionToolActions](../../src/core/file-tools/ExtensionToolActions.tsx) 按实际选区显示。 | 一个设置入口管安装和配置，工作区调用能力。文件系统变更不交给展示槽；普通文件菜单与详情可复用现有工具过滤，不另建“扩展专用选区”。 |
| 本地交互协调 | [FolderPlacementService](../../src/core/services/folderPlacement.service.ts) 和 [AssistService](../../src/core/services/assist.service.ts) 管各自交互；[directoryWatch](../../src/core/services/directoryWatch.ts) 以 bridge 会话身份和路径范围复用目录订阅，最后一个租用者离开才释放。 | 不因多个 Cordis service proxy 或多个视图就新开文件监听；界面关闭释放自身租约而非替其它页面取消所有订阅。 |
| 应用偏好、插件配置、项目数据 | [preference](../../src/core/services/preference.ts) 维护用户界面偏好；插件启用设置在原生 plugins-config.json，独立包安装/激活以宿主返回记录为准。项目/资产文件与数据库并非存储界面开关的地方。 | 管理页可按功能合并展示，不复制独立可写数据库。持久化必须按字段拥有者更新，不能用陈旧的整份快照盖住别人的写入。 |

## 2. 独立包如何使用同一套服务

1. [内置扩展宿主](../../src/plugins/feature-extension-host/index.ts) 依赖 bridge/ui/assetMedia/floatingPanels，创建并提供 extensionHost，自身停用时调用 dispose。可选的画布检查器依赖通过 `ctx.inject` 出现或消失，不阻塞其他功能。
2. [ExtensionHostService](../../src/plugins/feature-extension-host/logic/service.ts) 接收后端已安装记录。只有 enabled、active 且无错误的记录成为前端 Cordis 子作用域；同 ID 的清单改变先处置旧作用域，刷新未改变不重复挂载。后端失败不能继续宣称提供方可用。
3. [mediaChild](../../src/plugins/feature-extension-host/logic/mediaChild.ts) 注册文件工具、检查字段或媒体提供方。子作用域销毁时撤销注册并取消该宿主拥有的查看/工具请求，其他包不受影响。此处是**前端适配与展示**；原生进程、包验证和磁盘安装不由此前端类负责。
4. [运行时契约测试](../../src/core/__tests__/cordis-runtime.test.ts) 和 [扩展宿主测试](../../src/plugins/feature-extension-host/logic/service.test.ts) 已有依赖丢失、卸载、迟到响应、重复注册及同名能力用例；不再重复建立测试框架。可从这里扩展到真实 Worker 的定向门槛，模拟 IPC 并不证明 OS 完整隔离。

## 3. 两个原始阻断问题及放行条件（修复前证据）

### FE-1：实际的后台进度并未全部送达（P0）

[共享协议](../../src/shared/protocol.ts) 的 IPC_EVENTS / IpcEventMap 和 Cordis Events 都声明了 15 个推送事件。Rust [TauriEventSink](../../src-tauri/src/lib.rs) 发送 `ipc:push`，但 [BridgeService.startEventBridge / dispatchPushEvent](../../src/core/services/bridge.service.ts) 只转发了 11 种。少的四种并非预留字段：

| 缺失事件 | 实际生产者 | 已存在的订阅者 |
|---|---|---|
| tracedraw:progress | [batch](../../src-tauri/src/plugins/tracedraw_bridge/batch.rs) | [BatchWorkbench](../../src/plugins/feature-project-scaffold/components/BatchWorkbench.tsx) |
| review:progress | [review_pdf](../../src-tauri/src/plugins/review_pdf/mod.rs) | [ReviewDeckPanel](../../src/plugins/feature-review-deck/components/ReviewDeckPanel.tsx) |
| order:progress | [packer](../../src-tauri/src/plugins/order_pack/packer.rs) | [OrderPackPanel](../../src/plugins/feature-order-pack/components/OrderPackPanel.tsx) |
| apps:progress | [managed_apps](../../src-tauri/src/core/managed_apps.rs) | [AppManagerPanel](../../src/plugins/feature-app-manager/components/AppManagerPanel.tsx) |

**影响**：操作可能实际继续、最后的命令回执也可能成功，但这些订阅者在中途收不到该路径的进度。新检查从公开窗口监听入口注入 15 种类型正确的信封，经真实 BridgeService 和 Cordis，四个用例实际收到 0 次，应为 1。只模拟 Tauri 传输，不运行任何真实生产任务。

**审计时建议的最小修复**：在既有桥接路径补足明确允许的已声明事件，同时让新增事件走相同契约测试；不要直接放行接收到的任意字符串，也不要引入第二个事件总线。释放条件：15 个有效事件各送达一次，前端内部事件/畸形信封不会被当原生指令，根重启只剩一个活动监听；之后抽验一个低风险真实原生进度操作，对照开始、中途与结束。

### FE-2：相继切换两个开关，较早的后端设置会被覆盖（P0）

通过[真实设置组件](../../src/core/shell/PluginManagerModal.tsx)操作：后端测试插件初始开启 → 点击关闭 → 公开接口读回 false → 再关闭一个前端测试插件 → 后端读回 **true**。不需要并发即可重现；这不是“后端插件当场自动运行”的证明，风险是重启按错误的持久化值装配。[FrontendKernel.persistFrontendToggle](../../src/core/kernel/kernel.ts) 写启动时缓存的整份配置；[原生命令](../../src-tauri/src/core/host.rs) 和 [kernel 写文件](../../src-tauri/src/core/kernel.rs) 接收并替换整份。临时文件替换可防半份 JSON，却不能防丢失更新。此前“启动时已有其它开关保留”用例没有覆盖两次跨归属写入。

**审计时建议的最小修复**：在**同一宿主配置写入边界**内串行地读取最新值、按前端/后端所有者合并单项、原子发布。避免另开持久化服务；失败不可被设置页报告为“已保存”。测试先走当前真实设置组件和隔离 Web bridge，原生阶段再在临时配置目录内交错两种写入并重启，不能动用户实际配置。以下严格检查全部转绿后移除对应跳过项。

## 4. 有证据的下一层风险，不当作已复现事故

| 观察 | 可见边界/下一步 | 不做什么 |
|---|---|---|
| [TaskService](../../src/core/services/task.service.ts) 是内存进度记录及取消回调登记；[ToolRunner](../../src/plugins/feature-extension-host/logic/toolRunner.ts) 处理当前工具请求，[BackgroundJobStore](../../src/plugins/feature-extension-host/logic/backgroundJobs.ts) 处理原生任务投影。它们并不是三份完全相同的调度器。 | TaskService 的 complete/fail/cancel 与 clearHistory 没有统一清除所有 cancelHandlers；当前传输调用方会在 finally 注销，不能据此断言现有操作必然泄漏。先用临时任务覆盖终态后迟到事件、重复结束、清理回调，再决定最小补丁。 | 不用内存历史模拟崩溃恢复；不新建通用作业平台，不为所有只读预览制造持久化任务。 |
| [FileTools](../../src/core/file-tools/FileTools.tsx) 仍有 14 个固定工具；扩展已在共享文件菜单/相关按钮按选区展示。 | 以后若要求统一文件工具面板，可从现有 fileTools 槽及选择过滤读取活动贡献；先证明禁用立即消失、同名不同 ID 不互相覆盖。 | 不重写已有 14 个工具，不把设置页做成工具执行中心。 |
| 某些注册采用重复 ID 拒绝（命令、画布视图），另一些使用“同 ID 新贡献覆盖旧对象，旧清理不误删”的策略（工作区贡献等）。 | 记录每类槽的冲突政策，包能力 ID 带作用域；不应依赖碰巧相同的显示名或后注册顺序。 | 不强制把所有槽统一为另一张全局表。 |
| 模块 eager 导入、工作区首次访问后保留、前端缓存/订阅有不同的生命周期。 | 以同一发布构建分别测已禁用、启动未访问、第一次打开、第二次打开、关闭后的时间/监听/内存；不能用源码行数估计收益。 | 本轮没有真实启动耗时、峰值内存或用户库性能结论。 |

## 5. 如何复查

在仓库根目录的 PowerShell 运行（只使用临时内存状态，不读写用户项目、插件配置或真实软件包）：

```powershell
bun x vitest run src/core/__tests__/cordis-frontend-contract.test.ts
bun x vitest run src/core/__tests__/file-tools.test.tsx src/core/__tests__/extension-file-actions.test.tsx src/core/__tests__/shared-file-menu.test.tsx
```

初次审计基线使用 FILELANE_STRICT_ARCH_AUDIT=1 显式运行五个已知缺口。当前修复后的常规门禁已取消所有跳过，包括将来新增事件；每个新增事件需提供满足 IpcEventMap 的类型化测试数据。专项覆盖真实设置组件和真实 Cordis 前端，但**不是 Windows 安装版人工验收，不是原生重启/并发写入实测，也不是所有业务的端到端测试**。结构关系经本机 codebase-memory 定位，动态 JSX、Cordis 注入和跨语言调用不能仅凭索引推断，上述关键路径已对照源码及定向测试。

## 6. 后续实际修复：A2 事件桥与 A5 工作区能力入口

- [BridgeService](../../src/core/services/bridge.service.ts) 不再维护第二份事件字符串 switch，以既有 IPC_EVENTS 做允许名单。只接受声明的原生事件及对象形态的 payload，在唯一类型边界交给 Cordis；这不是逐字段业务 JSON schema 验证。四个漏转的进度事件现与其余十一种按同一路径送达。监听未就绪、代际被替换、注销后已排队回调均不能继续转发。释放旧监听只释放自己的订阅。没有新增总线。
- [FileTools](../../src/core/file-tools/FileTools.tsx) 已消费现有 UIService.fileTools 注册快照。从浏览工具栏记录完整选区；画布通过 [canvasFileSelection](../../src/core/shell/canvasFileRequest.ts) 与画布右键共用物理文件映射（同一物理路径别名只执行一次，混有非物理项则拒绝整组）。原生文件菜单、现有项目库更多操作和文件工具面板继续复用 [ExtensionToolActions](../../src/core/file-tools/ExtensionToolActions.tsx)、toolSelection、各已激活能力既有 run 回调；内置十四项不迁移。
- 面板显示适用于**整组选区**的活动工具；同标签显示提供方，连提供方名称相同时显示登记 ID。禁用/替换实时撤销，旧按钮的延迟点击也不能调用已退休登记。已有本地文件工具运行期间不允许额外开启扩展工具；发生真实磁盘变更后，需重新打开面板，以免旧路径/大小等元数据被错误使用。沿用原有扩展结果浮层。
- 提供方检查器本轮没有另造。浏览、画布、项目库、资产库的检查器复用 [FileInspectorOutlet](../../src/core/file-tools/FileInspectorOutlet.tsx) 与现有注册；回归确认切换文件时撤销旧请求、忽略迟到/未登记结果，撤销提供方后不再显示。没有真实 Windows Worker 运行与跨进程检查器证明。

**实测（当前改动后的工作树）**：以下七个定向文件 **72/72，零跳过、零失败**。普通事件契约 18/18，其中 15 个原生事件、非法信封、启动/撤销生命周期、设置开关已恢复契约；文件工具 6/6，包括真实浏览组件中点击顶部工具和右键、Ctrl 混选时两处隐藏、切换新标签无旧选区、已激活内置及独立包同源、磁盘变更后旧选区拒绝直至重新打开。测试使用真实 React、Cordis 与扩展宿主的前端子作用域，IPC/原生窗体传输和磁盘结果均是受控模拟。

```powershell
bun x vitest run src/core/__tests__/cordis-frontend-contract.test.ts src/core/__tests__/cordis-runtime.test.ts src/core/__tests__/file-tools.test.tsx src/core/__tests__/extension-file-actions.test.tsx src/core/__tests__/shared-file-menu.test.tsx src/plugins/__tests__/archive-workspace.test.tsx src/core/__tests__/workspace-frame.test.tsx
```

尚未操作用户实际桌面，也未运行 TraceDraw 生产、软件安装、订单打包或改写真实文件。实际原生宿主进度的外部操作验收另行按用户工作范围触发，不能将模拟 IPC 的结果表述为完整跨进程 UI 实测。
