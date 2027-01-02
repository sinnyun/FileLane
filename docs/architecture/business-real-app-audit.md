# 第 5 项完整实际应用验收矩阵（独立复核）

本页记录用户要求“全面启动实际测试”后的覆盖和证据，范围为本轮 FileLane 业务能力迁移及受影响原有入口。不是软件历史全部功能逐项重新测试。第 5 项的源码及此前分层验收见 [业务迁移实施](business-plugin-migration-implementation.md)。实际测试由唯一原生真实应用运行器启动隔离版 Windows FileLane；本页独立复核结果，自己未启动、操控桌面或使用真实用户文件。**最终放行：独立报告审计 113/113 检查通过，0失败/0跳过；测试矩阵范围内真实 UI/原生 Bridge 通过，不宣称历史全部功能均通过。**

## 一、证据强度和安全门限

测试中必须区分：

- **真实应用 UI（A）**：启动本轮私有编译 FileLane/Tauri/WebView2，连接真实 WebView2 的 CDP，透过真实按钮/菜单操作触发生产 Bridge，不替换结果。无需操控当前用户桌面；本机 Native picker 或系统第三方应用如未实际操作，单独标明。直接 invoke 与实际 UI 操作分别记录。
- **真实宿主 Bridge（B）**：独立临时 config/cache/data，真实 Windows BackendKernel/Cordis/IPC/Worker；不等于实际工作区点击。
- **真实独立 EXE（C）**：直接运行标准 ZIP 中的 Worker，以实际文件和真实结果校验协议；不代替宿主 UI。
- **真实 Chromium 前端、模拟 IPC（D）**：真实 React/Cordis/菜单、测试桥重放真实 Worker 结果或提供合成数据；不能作为 A 层实际应用/原生行为。
- **静态守卫/类型检查（E）**：防止结构越界；不证明 UI、Windows 路径、进程与生命周期行为。

本轮 A 层使用基于 60588a4 源码的私有原生 Debug 二进制及当前前端 Vite（后续纯前端修复复用同一二进制），私有 Tauri identifier、私有配置/缓存/资料根、私有 WebView2 Profile 和非输入 Win32 desktop，真实用户的正常 FileLane 程序和文件、生产配置、扩展安装目录不动。原生 agent 独占编译和实际启动，其他模块在同一真实应用按顺序测试；三次独立正常退出样本与两次定向复跑分开记录。启动前后核对二进制身份、hostInfo 指向私有目录、实际活动桌面未被改变；结束时核对正常退出码和测试进程树归零。无真实第三方 QuickLook/CDR 应用启动、无外部文件归档压力或网络发布。本页是逐项审查表，待测项不能因旧测试通过升格为本次 A 层已通过。

## 二、覆盖矩阵（M1–M5 及程序基础）

“此前证据”为第 5 项已有记录，不重复统计；“本轮真实 app”栏只根据最终实际运行结果填。

| 验收编号 / 范围 | 具体实际验收判据 | 此前证据 | 本轮真实 app |
|---|---|---|---|
| R1 启动与隔离 | Win32 私有桌面、WebView2 CDP / Tauri IPC 实际就绪，真实配置/log/cache/data 私有；应用显示浏览主页，原 shell 正常 | 旧 [real-app-acceptance](real-app-acceptance.md)，20 UI 项且没有安装包 | 已验证 A：第四轮 3 次 warm 私有桌面/Profile/UI/IPC 生效；首轮启动冷样本来自早期失败运行，不合并 |
| R2 工作区与持久状态 | 浏览、项目画布、项目库、资产库、工作室至少切换并确认实际目标 DOM；实际打开/关闭项目，不能只截图 | 旧真实 A + [工作区模拟入口](workspace-integration-acceptance.md) | A：五工作区各 3 轮、项目开关；第三轮 6 次快速切换相机矩阵均有限、无 React pageerror；第四轮未再次空屏；第六轮实际聚焦入口复测通过 |
| R3 程序正常退出／重开 | 3 次实际启动/退出；至少一新包已启用与一已安装但禁用的状态、模板选项、宿主偏好被持久化；重开正常生效；真实进程退出码 0，自然归零 | 旧 A 为无包偏好重开，[分层包交付](extension-delivery-acceptance.md) B 层验收 | 第四轮 3/3 退出码0、自然残余0；第五与第六次单项定向均自然归零；两个重开 9个已安装包启用/停用状态与模板扫描选项实际持久化。此前失败和 forced 清理保留诊断 |
| R4 管理和安全 | 统一设置 → 插件管理；本地标准 ZIP 安装前/后、默认未启用、点击启用和停用、逐项卸载；其他包贡献不受影响；坏包明确错误，原记录未损坏 | 旧 [管理界面](plugin-management-evidence/) D；旧交付 B；三新包 B/C | A/B：三个 ZIP 真实 Bridge 安装＋设置实际刷新/启停；9包原生默认禁用、真实更新/坏版保留/卸载/重装通过。非输入桌面 native picker 未完成 |
| R5 双内核宿主停启 | 前端与后端扩展宿主各独立开关及多轮恢复；后端停用旧命令确实不可用，前端停用不混淆原生状态；实际包不误删 | 旧 A 无已安装包、此前 B/D 生命周期 | A：前后端宿主各 3 轮（首次尚无包）；实际包自身禁启与贡献消失通过；9包重开检查了双宿主偏好 |
| R6 文件基本交互（M5 不外置） | 真 NTFS 合成目录创建、F2 重命名、复制、移动、同名冲突不覆盖、删除；对原件/目标 SHA、实际存在状态比较；外部写入 UI 自动刷新、缩略 PNG 实际像素 | 旧 A F2/watch；B transfer7/7 | A：13/13；创建/重命名/复制/移动/冲突不覆盖/永久删除/watch实际像素/source、文件夹外联入画布及浮窗焦点通过 |
| M1-A 原生多算法 | 右键「多算法文件校验（FileLane 内置）」打开原工具页面；原 SHA-256/SHA-512/CRC32 真计算与 fixture bytes 独立匹配；报告源身份明确、无额外变更，真实取消仅在已开始长任务时计 | [M1-A/C](shared-file-capability-m1.md) D，旧原生工具 | A：四工作区实际4/4三算法；SHA-256、SHA-512、CRC32 与真实源字节匹配，源 SHA/mtime 检查通过；原生长任务取消 UI 本轮未单独测试 |
| M1-A 旧报告 | 现有 File Integrity SHA256、Text Lens 文本统计真实包继续可安装启停、从共享菜单发单一报告；完整选区、拒绝混入离线/不支持格式；报告与实际源独立比对。后台规则非自动执行、手动执行/暂停另计 | [M1-A/C](shared-file-capability-m1.md) D，[旧包验收](extension-delivery-acceptance.md) B/C | B：同一实机真实 Bridge 旧包 SHA/文本/后台/失败和取消通过；旧工具在四工作区真实按钮逐项点击未另覆盖 |
| M1-B/M2 真实专业报告（浏览） | PNG/JPEG 选区的右侧检查器、右键和「批量…」工具显示真实字段、源单位 PPI/mm/EXIF；两工具各一次实际请求，双文件选序一致；损坏文件明确非成功 | [专业界面回放](business-extension-ui-evidence/README.md) D14/14；[实际五包](media-migration-acceptance.md) B1/1，专业 C66/66 | A：PNG/JPEG 两检查器与工具真实通过；双文件批量两项复测通过，按实际 operation 路径/报告序号检验共32字段/单位；损坏/混选与源文件检查通过 |
| M1-B/M2 同能力（项目画布） | 已打开真实测试项目，在真实文件节点得到同一专业字段和正确报告；禁止误把非文件节点投给 Worker | 同上 | A：两种实际专业检查器/工具通过 |
| M1-B/M2 同能力（资产库） | 实际创建或打开独立测试资产库并索引合成普通文件，选择实际资产，检查器和右键的两种报告真实可用；离线/混选不误执行 | 同上 | A：两种实际专业检查器/工具通过；真实离线 fixture 未单独执行，不升级此前 D 层结论 |
| M1-B/M2 同能力（项目库） | 测试项目库在线文件，现有详情/操作得到报告；未检出或兼容的离线状态禁止执行 | 同上 | A：两种在线专业检查器/工具通过；真实离线 fixture 不升级此前 D 层结论 |
| M2 旧媒体/普通路径 | 旧 SVG/PNM/3D 仍可用，各通过真实预览能力并确认合法输出；原始图像缩略加载、原播放器、扩展预览与系统快速预览保持独立。扩展停用后入口消失。PNG/JPEG/PSD/PDF 等内置 provider 签名不因新报告包改变；不要用签名证明实际解码所有格式 | [M2](media-migration-acceptance.md) B1/1；D 媒体7/7、旧3D8/8 | A/B：浏览/画布/资产3处真实 SVG 浮窗、4缩略+4预览+3D网格实际通过。QuickLook 只验菜单保留、不启动；复杂 PSD/PDF/RAW 仅此前边界 |
| M3 模板只读扫描 | 私有资产库的 .tdraw 真实扫描内置/外置，必要变量、页序、重复字段、默认值及母版 SHA 对比；真实入口选择，不另造测试 IPC；损坏错误保留已成功旧槽位、禁用外置切回内置、已选偏好重开 | [模板协议](template-scan-acceptance.md) B/native1/1、C15/15、D9/9 和 store4/4 | A/B：资产库实际选择默认内置和 V5 Worker、两类模板各9槽位；格式损坏明确警告并保留旧已验槽位/时间，恢复后重扫；外置选择重开验证 |
| M3 工作室互通／母版生成 | 同一原持久模板条目进入工作室「批量物料生产」动态字段；使用合成人员名单真实生成一份输出，数量、变量与原件 SHA；仍由内置生成，不把 V5 当可写产物协议 | 旧 grid1/1 及模板 D9/9 | A：切换两种自定义模板动态字段，非法文件名拒绝创建，真实批量两次写入独立版本/原件SHA不变，已返回项目首页；未启动真实 TraceDraw/MCP |
| M4 审阅 PDF | 真实工作室审阅选页、顺序、导出，实际 PDF 页数/方向、两次自动版本不覆盖、源 SHA 未改；缺页/容量不足需以实际触发并观察才可标通过；外置产物未批准 | [PDF](review-pdf-artifact-boundary.md) B8/8、D3/3 | A：第五轮正式点击两次、两个实际PDF版本；共请求6页，缺项跳过后5页 A3横向，2,131,567 bytes，缺页和超过目标提醒，v1与源SHA保持；收集篮仍可见且两次 hit-test 不交叠 |
| M5 高风险功能保留 | 界面切换及正常文件/项目功能无回归，不因新包停用导致工作区不可用；只有实际涉及验证的业务才记通过 | 此前规划不迁移；源码和定向守卫 | A/B：四工作区真实业务入口、基础文件、插件生命周期、快速隐藏画布和模板互通通过；文件夹外联和顶部聚焦、PDF实际复测通过；整库归档/ACL、AI、Eagle、真实 CDR/MCP、跨设备同步未测 |
| P 性能与资源 | 3 次启动冷/暖测量明确定义、同一硬件/构建；UI/extension IPC ready 分别采点，应用+WebView2 树 CPU/RSS/退出情况；native 新报告/旧媒体真实冷热单独记录，任何无对照不得报提升倍数 | 旧 A 无包 cold 5.259s、warm 1.906s/1.905s；[M2 小型原生样本](media-migration-evidence/native-migration-metrics.json) | 第四轮 warm 3次 6.467s/1.995s/1.962s；扩展就绪6.479s/2.887s/2.861s；均自然退出0。9组1秒空闲 CPU（单核口径）中位0%、最大39.78%，应用+WebView进程树RSS中位603.2 MiB。早期冷4.983s属失败轮。不是正式 release A/B 或长时性能测试 |

## 三、运行过程的失败与分离复测

**初次隔离实机运行不是成功验收。** 已核对原始 attempt-162345 报告：37 条检查（30 通过、7 失败），记录 2 次启动。首次实际 native 文件选择器操作未及时完成，设置刷新按钮处于 disabled，导致两个报告包未就绪及下游用例无法继续；另有永久删除测试事件清理异常、画布聚焦定位超时、工作室 module 对私有目录层级检查不匹配、包 module 对 unit payload 传 map、重启包基线未建立。首进程未正常退出，8 个私有残余由仅对此私有进程树的兜底清理归零；二次启动未形成重启证据。不能把这轮自然退出失败或未执行的功能报为通过。这里包含已确认的测试 harness 适配问题以及需要继续通过实机复现的 UI 路径问题，不先把每个失败都归因于 FileLane 业务代码。

对应代理已调整私有路径、unit payload 等已确定的 harness 问题并重新运行。若 native 文件选择器无法在非输入桌面可靠操作，本轮用真实宿主 install IPC + 设置刷新/启停替代，明确该下游安装流程真实，原生打开对话框点击不算覆盖。最终结果需与第一次运行独立记录，不累计。

第二次运行汇总（97/104，7 失败，2 次启动，尚未作为放行）：三新/旧包均通过真实 Bridge 安装与设置刷新；8 个四工作区专业报告+4 处原生三算法+3 处真实 SVG 浮窗通过。两批量报告由于期望以点击时间排序、真实工具按选区数组顺序返回而尚未通过，须核对实际完整 paths 和各字段组后复测。文件删除确认当时截图显示程序已永久删除唯一合成项，但测试回调解绑发生 Python `dialog` 异常，不能仅凭 toast 算通过。随后项目/浏览切换时实机截图出现整屏纯暗背景，工作室和设置按钮无法定位；这是实际观察到的前端异常。[真实 CDP 诊断](business-real-app-evidence/diagnostic-react-black-screen.json) 和 [空屏截图](business-real-app-evidence/diagnostic-react-black-screen.png) 已确认 `Uncaught Error: Maximum update depth exceeded`、SVG NaN、React 根节点清空且原生 IPC仍可用；必须定位并复测真实根因，不能只修改 selector 或重载。原生 9 包能力模块仍能经真实 IPC **43/43、25/25 清单能力** 完成。空屏令工作室部分 UI 与包重启基线未得，第一次私有进程未自然退出（8 残余，兜底归零）；第二次启动未形成合格的 package+scanner 持久化验证。不累计第一、第二次结果为全通过。

**已定位并阶段性修复空屏：** 画布打开的延迟 fit-view 与保活 Hidden Workspace 同时发生，D3 相机动画在零尺寸视口产生 NaN；MiniMap 比较矩形各值时 NaN 不等自身，external store 每次读取被视为变化，最终触发 React 最大更新深度。现已限制零尺寸/隐藏相机操作、结束动画并保持最近有限相机、拒绝 NaN viewport、保护缩略导航和背景。复现及修复说明见 [真实文件/画布异常报告](actual-app-file-interaction-acceptance.md)，真实 Chromium（模拟 IPC）8 个隐藏时点 **8/8**，无 pageerror/NaN；[原始记录](actual-app-file-interaction-evidence/hidden-camera-browser.json) 和 [截图](actual-app-file-interaction-evidence/hidden-camera-recovered.png)。画布定向 42/42、增量逻辑复测 21/21 是 D/E 层，不等于当前真实复跑。第三轮实际快速隐藏/恢复画布 6/6，无 React 错误、相机矩阵有限，见 [原生实机截图](business-real-app-evidence/canvas-hidden-regression.png)；其完整聚焦入口在下文单独复测。

第三次（105/107，通过真实批量两项、文件删除及 6 次隐藏画布实际回归）没有再次 React 空屏；保留了原错误和复测来源。两个批量旧失败属测试期望按 Ctrl 点击时序排序而非真实选区数组顺序；实际复测依据每组操作的完整绝对路径、报告序号与合计32个字段及单位比较，24/24 扩展界面用例通过，并未因修复而放松内容断言。文件删除真实磁盘状态、其他原件及 9 个包状态复测通过。工作室初次同名「输出文件名」匹配两个 DOM 结点，查明常驻隐藏的普通物料页而非两个可见输入；画布入口当时首页卡片尚未及时出现，测试跳过了点击。这两处修订只改 locator 等待/作用域，均保留真实入口。三次 warm 启动中首次仍未正常退出（残余8/6，兜底0），后二次自然退出。

第四次（111/113、3 次 warm）实际完成 M3：两个模板各9槽位内置和 Worker 一致，选外部模板扫描明确无隐式回退；破损临时管理副本保留旧成功槽位与时间，恢复后重扫；工作室切换自定义字段，非法文件名阻止写入，正常批量生成两份有版本的真实 .tdraw（每份1页、2卡、445×317mm、364个可编辑对象ID、4处图像槽位实证），母版和原件 SHA 未变；[模板扫描及生成截图](business-real-app-evidence/studio/)。三次标题栏正常退出码0，无私有进程残余，重开两次包与模板选项确实持久。其余两项待解决：审阅 PDF 正常按钮被悬浮收集篮实体覆盖（[实际截图](business-real-app-evidence/diagnostic-pdf-shelf-overlap.png) 和 [CDP hit-test](business-real-app-evidence/diagnostic-pdf-shelf-overlap.json)，不是测试等待问题）；浏览「添加到画布作为参考」已处于「项目操作」折叠菜单内，旧脚本未展开该菜单。禁止 force click/脚本直接点击隐式入口冒充 UI 验收，需修复布局或通过真实入口复测。

第五次（112/113）修复并实测审阅 PDF：仅嵌入工作室的审阅 footer 预留全局浮动收集篮的空间，主按钮使用现有主题主按钮，不移除该浮动功能。真实 1280×840 CSS viewport、DPR 1.5 中分别点击两次导出，两个点击时的矩形均不交叠且中心命中按钮，仍可看到收集篮（[修复后实机截图](business-real-app-evidence/studio/studio-00-pdf-shelf-clearance.png)，[第二版实际结果](business-real-app-evidence/studio/studio-02-pdf-v2.png)）。真实六个合成素材中故意移走一个，输出 PDF 内部实际5页 A3横向（1190.55×841.89pt），2,131,567 bytes；实际显示缺页及超过设定0.5MB上限两个警告，两次自动生成 v1/v2，各自存在，v1 哈希与原始合成源均保持。第五次只做单次 warm 定向实际复跑，正常退出307ms、自然残余0；保留第四轮已经完成的3次独立生命周期样本，不将其再次计入第五次。仅剩顶部聚焦工作流未通过：已正常开启浏览「项目操作」下拉并加入外联目录，画布真实文件夹、文件缩略图和检查器显示正确；但选中节点时工具栏向左越出画布边界，聚焦按钮被左栏目录树截获，CDP 正常 click 被拦截（[实机截获诊断](business-real-app-evidence/diagnostic-focus-toolbar-left-rail.json)、[截获截图](business-real-app-evidence/diagnostic-focus-toolbar-left-rail.png)、[外联目录已持久化](business-real-app-evidence/external-folder-reference-persisted.png)）。这是第三个真正界面缺陷（不同于以前的空屏及收集篮冲突），不能把标题内备用聚焦按钮当作顶部工具栏已通过。后续共享节点工具栏修复与实机复测见下一节。

第六次（最终 **113/113**，单次 warm 定向）使用共享 `BaseCanvasNode` 的选中工具栏边界补偿，保留 XYFlow 原有 transform，以实际画布 CSS 坐标限制工具栏；工具超宽时折行/限制尺寸，隐藏零视口不更新。真实外联引用节点已从前一轮写入项目文件；本轮重新打开真实项目，从节点顶部「聚焦」正常点击，而非标题备用入口。实测工具栏矩形 [249,143.27,818,174.61] 完全位于 CSS 画布 [241,132,995,814]（坐标为 left/top/right/bottom），聚焦按钮九个采样点均命中。打开完整真实文件夹悬浮浏览器，看到同一图片并从真实缩略读取绿像素比例0.812，关闭悬浮面板，外联源2项 SHA 前后相等且没有生成 .filelane 到外联目录。[修复后的工具栏截图](business-real-app-evidence/files-focus-toolbar-clamped.png)、[真实悬浮聚焦](business-real-app-evidence/files-focus-browser.png)、[该项原始结果](business-real-app-evidence/real-file-focus-retest.json)。此次 warm 正常退出412ms、无残余。截图显示独立「血缘」状态胶囊与工具栏中部有视觉叠放；本项实际验证上下文是聚焦按钮九点命中和整体画布边界，不将它扩展为所有其他节点工具、所有布局均不重叠或逐项已点击。

## 四、最终结果与计数规则

最终 [完整真实运行报告](business-real-app-evidence/real-app-report.json) 113项通过、0失败、0跳过，包含24个扩展实际 UI、13个实际文件交互、9个工作室真实能力、43个同一实际 FileLane Bridge 的独立扩展检查（其中25项为所有9包声明能力），余24为隔离/工作区/生命周期/重启与画布回归。报告保留8次前期诊断启动、12个历史失败检查及复测来源，另有首轮独立原报告；最终3次 warm 生命周期样本和两次 warm 定向验证均自然退出码0、测试进程树/WebView归零，没有把 forced cleanup 算自然退出或把第三至六次 warm 测量改称冷启动。独立审计通过验证每项名称、结果状态、真实输出、时间/错误、fixture与源核验，不能将各子检查、父测试、旧测试的数量相加。尤其此前 9 包 260/260 是真独立 EXE 组合验证，不是 260 次实际程序 GUI；M1 Vitest24、共有守卫98和业务定向37互有交集。

- 真实运行器：[test-business-real-app.py](../../scripts/test-business-real-app.py)，复用 [test-architecture-real-app.py](../../scripts/test-architecture-real-app.py) 私有原生运行门；四个独立模块由同一 Windows FileLane 顺序执行。
- 已知旧真实基线：[旧真实启动记录](real-app-acceptance-metrics.json)，不是本次三新包实测。
- 已归档：[扩展真实原生能力验收清单](full-extension-real-app-checklist.md)、[真实原生43项原始记录](full-extension-real-app-evidence.json)、[文件交互记录](actual-app-file-interaction-acceptance.md)、[工作室9项真实验收](business-real-app-evidence/studio/studio-results.json)、[首轮失败原报告](business-real-app-evidence/diagnostic-first-attempt-report.json)。最终证据目录保存实际截图、native binary identity、原始异常及统一报告。普通 favicon 或故意合成的无预览资产404仍保留原诊断日志；后段有效进程无未捕获 React pageerror。未可靠操作 native picker、未安装系统应用、未实测真实用户库、专业大文件与跨工作区所有节点工具按钮、真实 Explorer OLE/QuickLook、正式 Release 和长时性能，保持未验证；不将这些记录为通过。

### 不启动应用的独立报告检查

在项目根目录执行 [证据 JSON 审计脚本](../../scripts/audit-business-real-app-report.py)：

```powershell
# 实际已归档报告（后续可替换为新一轮完整 JSON）
python -B scripts/audit-business-real-app-report.py --report docs/architecture/business-real-app-evidence/real-app-report.json --expected-head 60588a4
# 历史无包基线不能用来填补本轮业务覆盖，请明确加 --baseline
python -B scripts/audit-business-real-app-report.py --report docs/architecture/real-app-acceptance-metrics.json --baseline
```

独立脚本只读取证据：核对逐项结果和计数、唯一业务模块、三次完整真实 Tauri/profile 记录和两次定向样本、退出码 0、自然归零与强制清理后的残余分别验证；以及关键实际数据字段、三算法、真实缩略像素、模板与 PDF、顶部焦点命中及源指纹。已从最终归档 JSON 运行并返回 exit0，无审计错误。它不能替代业务断言、GUI/真实 Worker 或漏洞审查。已用旧真实 20 项报告验证：显式 baseline 模式通过；省略 baseline 时正确报告四个真实业务模块没有记录，不会给过去的启动检查授予新业务验收。

**完成口径：** 本轮真实应用覆盖矩阵已通过；对其他关键路径保留准确的未验证边界。未运行真实应用不算完成全面实际测试。不存在把用户真实资料、生产安装或普通外部应用作为回归夹具的授权。
