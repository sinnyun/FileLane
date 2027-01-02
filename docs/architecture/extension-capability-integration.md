# 公共扩展能力接入与工作区任务 · 2027-01-02

## 这一轮交付

统一插件能力而不是新建第二套扩展界面：程序插件和独立 Worker 继续调用现有 Cordis 服务、工作区贡献、媒体和任务组件。用户管理安装/升级/启用仍在统一设置；真正处理文件或配置后台规则，在工作区的实际使用入口完成。没有迁移业务插件。

| 既有协议能力 | 共用入口 | 本次处理 |
|---|---|---|
| V1+ 缩略图 `thumbnail` | AssetMediaService / 原生 AssetMediaRegistry、已有文件卡与缓存 | 沿用 provider 选择及缓存，不新增专用文件视图 |
| V1+ 预览 `preview` | 共用文件详情和预览、系统默认打开与 QuickLook 保留独立 | 沿用现有静态能力；V3/V4 声明 mesh 时使用可信交互面板 |
| V2+ 文件工具 `tool` | 已有 FileTools 与 FileContextMenu → UIService.fileTools、`toolSelection`、ExtensionToolRunner、TaskService | 两个入口共用完整选区匹配，整批拒绝混选与失效路径，停用撤销贡献。保留单一报告 |
| V2+ 检查器 `inspector` | 共用文件详情的 FileInspectorOutlet / AssetMediaService | 根据格式与来源叠加多个已启用检查器，丢弃旧文件响应；不新开检查器管理页 |
| V2+ 后台规则 `background` | **已有任务面板 → 扩展任务** / BackgroundJobStore → native | 移除设置中的规则操作及轮询。支持已安装扩展的规则、输入、报告、手动执行、暂停、取消与失败反馈 |

新工作区槽位 `task-panel` 是现有 `registerWorkspaceContribution` 的一个受控区域（非独立服务或新的 SDK 运行时）。扩展宿主只注册一次，`ctx.effect` 随停用解除；WorkspaceScope 只在当前活动工作区提供贡献。Project 已有左轨 TaskPanel，Library 复用原任务记录；Browse/Archive 在同一 WorkspaceFrame 中提供默认折叠的 TaskPanel，不打开新窗口、不覆盖文件区。非活动/嵌入工作区不重复挂载。

## 实际操作及边界

1. 在浏览、资产库、项目画布真实文件卡或项目库在线文件视图选中文件。打开“任务 → 扩展任务”，展开某个规则。
2. 通过“追加当前选区”或“用当前选区替换”明确编辑该规则的**草稿**，没有默认选中某个后台扩展或自动保存。如果混有文件夹、离线文件、虚拟卡、错误格式、重复文件、超出 16 个文件或本次选区 512 MiB，拒绝整个选区；不静默丢弃不匹配文件。也可沿用系统文件选择器。
3. 浏览跟随当前活动栏；画布使用与文件菜单相同的真实文件节点映射（相同物理引用只计一次）；资产库使用与统一右键相同的状态/本地路径检查；项目库仅接受文件视图真实完整选择，未检出归档或未取得跨目录搜索结果的完整文件信息时不猜路径。
4. 追加与替换必须显式点击。已有路径的完整合计大小与文件实时可读性由原生 configure 再校验；不使用前端缓存元数据作权限证明。点击“保存设置”后才保存。保存前关闭面板或切换工作区会丢弃草稿，界面有提示。
5. 有效规则可设仅手动、定时、文件变化。每扩展 ID + capabilityId 按**原有原生规则键**保有一份全局配置，不伪装项目独立规则。自动执行须显式启动，暂停保留文件列表；手动执行时可发取消请求，收到受理仅表示已请求，等待宿主真实状态。
6. 面板只有展开并选中“扩展任务”后才读取/轮询（1.5s），切换标签、缩起或工作区离开时注销轮询。原生自动规则不受界面是否挂载支配。无后台扩展时显示提示；旧协议仅声称后台而未具备 V2 的不显示可运行规则。已禁用扩展规则保留可读状态，不能运行。宿主停用后扩展分页及其贡献消失，公共任务面板不消失。

## 新增插件是否需要改主程序

对仓库里已经支持的 V1–V4 能力，新扩展只提供合规 manifest、被宿主接受的 native worker、能力 ID、受支持后缀与协议版本，遵循既有 ZIP/官方仓库校验、报告字段和资源限制。安装、更新、启停后由 Cordis 子作用域将声明接到现有入口：无需增加一套面板、命令或动态 HTML，也无需为了每一个同类扩展修改主程序。此轮分别以 TXT 文本检查、PNG 图像检查两种后台声明验证按能力各自筛选/保存/手动执行的共用路径。

已有报告格式可表达只读分析、统计、检查结果；不把同一能力 ID 或文件扩展名当作权限。新的真实需求若超出现有契约（例如可写输出事务、多输入角色、跨进程作业独立终态、专业交互 UI），应先明确本地权限与实际输入输出、复用已有服务，再局部扩展现有协议；本轮未实现任意第三方前端代码加载、通用 V5、写回权限、重试调度和第二份任务数据库。

## 复跑

从项目根目录执行：

```powershell
bun x vitest run src/plugins/feature-extension-host/components/ExtensionBackgroundRules.test.tsx src/core/__tests__/workspace-frame.test.tsx src/core/__tests__/task-panel-and-thumbs.test.ts src/core/__tests__/task-lifecycle.test.ts src/plugins/workspace-library/library.test.tsx
python -B scripts/test-extension-modes-browser.py
```

第一轮定向 5 文件 51/51，TypeScript 通过。真实 Cordis / WorkspaceFrame / TaskPanel 测试使用模拟 IPC，验证两种扩展规则、混选/离线拒绝、保存后运行、原生报告保留、非活动/嵌入/折叠不轮询、停用与四工作区恰一个任务面板。第二条真实 Chrome 验收 9/9 通过，使用隔离临时资料和模拟 native scheduler；包括共享资产右键、混选及离线拒绝、取消终态、检查器、实际资产库规则选区、定时/文件变化及停止轮询、浏览、画布、禁用与卸载。证据：[结果清单](extension-capability-evidence/results.json)、[工具报告](extension-capability-evidence/tool-report.png)、[检查器](extension-capability-evidence/inspector.png)、[后台任务](extension-capability-evidence/background.png)。均不读取或改写真实用户文件，不等同真实 Windows worker 的完成、数据恢复或 OS 级安全隔离。

相关：[统一插件规格](../plugin-architecture.md)、[工作空间契约](../workspace-architecture.md)、[原任务执行验收](task-execution-acceptance.md)。
