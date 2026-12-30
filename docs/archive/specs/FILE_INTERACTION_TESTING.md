# FileLane 文件交互回归：从实际入口到磁盘结果

**判断标准：界面响应、IPC 被调用、磁盘操作成功，是三个不同结论。** 例如，仅让 F2 输入框出现不能证明 Windows 成功改名；手工发送 Tauri 的 drop 消息不能证明资源管理器能把文件交给窗口。不要把某个桌面动作的合成事件测试写成“系统功能通过”。

2026-12-30 Windows 实测：[基础交互（10 通过、0 失败、3 未运行）](../evidence/file-interactions-evidence/README.md)。模拟桥接通过的 138 项与这 10 项分开计数。物理鼠标 Explorer 入/出、跨权限、第三方程序、实体输入法、云盘和 SMB 不在这次基础实测之内。

## 一键选择本次范围

在 FileLane 项目根目录打开 PowerShell。无需先启动普通 FileLane。

~~~powershell
# 仅列测试入口，不启动软件或构建；双击仓库根目录「test-file-interactions.bat」也可看用法
python -B scripts/test-file-interactions.py plan --area all

# 普通开发：只测改动模块，可选择多个 area，不构建 Windows 应用
python -B scripts/test-file-interactions.py quick --area basic rename
python -B scripts/test-file-interactions.py quick --area refresh

# Windows 真机、一个临时工作区、左右各一个合成目录：基础操作与真实磁盘结果
python -B scripts/test-file-interactions.py native --area basic

# 分开验证此次改动的专项，而不是重跑所有功能。各原生 runner 严格串行
python -B scripts/test-file-interactions.py native --area rename
python -B scripts/test-file-interactions.py native --area refresh
# 画布内的子目录卡片投放/父子分区文件传输专项（不挪动物理鼠标）
python -B scripts/test-file-interactions.py quick --area canvas-drop
python -B scripts/test-file-interactions.py native --area canvas-drop
# 仅在预留桌面上使用：只能操作测试窗口，须人在场按脚本指引将其置前
python -B scripts/test-file-interactions.py native --area drop --drive-pointer
~~~

- 可选范围：`basic / rename / drop / refresh / selection / canvas / canvas-drop / archive / library`。只有主动选 `all` 才展开这些文件交互范围，不含全项目测试/发布。每个功能使用自己已有的隔离 runner，并不宣称不同 runner 共用一次构建。
- 快速测试需要本仓库的 Bun 依赖；原生测试需要本机 Windows/WebView2、本项目完整离线开发环境、Python 的 Playwright、psutil、Pillow。OLE 专项额外需要 pywin32。使用项目已有依赖，不自动安装软件。
- 原生验收不要同普通 FileLane/Cargo 并行。入口持有原生互斥锁；各 launcher 拒绝抢占已打开的常规进程。请自己正常保存、退出，不强杀用户进程，不更改 UAC。仅使用自动生成的临时目录/独立配置。任何 `blocked/not-run`（含剪贴板占用、窗口非前台）都不是通过。
- `basic` 不读取或覆盖已占用的系统剪贴板，改用右键双栏复制/移动保留传输验证；只有在空剪贴板上才另外走真实 Windows CF_HDROP 和文本路径。关闭全局剪贴板管理器或清空剪贴板不是普通测试前提；需要完整手势验收时请在干净的 Windows 测试用户会话运行。不要为测试清除个人剪贴板。不要清空回收站。
- 每种 native runner 的控制台打印 `EVIDENCE`（私有 TEMP 路径）。基础输出 `file-interactions.json`，重命名 `browser-rename.json`，OLE `external-ole.json`，刷新 `live-refresh.json`，画布子目录拖入 `nested-drop-results.json`。只有每个 case 的实际状态是 pass 才可报告通过。静态检查/用例代码存在并非通过记录。保留失败、跳过原因，记录提交/工作树、日期、Windows/权限、构建，以及测试类型。不要提交全屏隐私截图或私人文件路径。

## 入口与边界

- **普通浏览、左右分栏、Miller、画布文件夹内、悬浮聚焦浏览器**并非五份相同实现。普通/聚焦浏览采用共用文件视图，Miller 的键盘/焦点、画布文件网格的拖拽与跟踪另走分支。因此首次绑定或路由修改，必须从多个入口分别验证，不能仅测共享函数。
- **公共档案**是归集的副本与元数据，添加/复制不能移走原件；画布参考不是默认复制。**项目库**含索引记录、归档卷/离线项、签出工作副本，不能默认所有卡片都代表可改名可复制的在线文件。只撤下索引、标记待移除，不等于删除原件；有权限的真实操作针对解析出的工作文件。
- **证据分层**：`D`=在真实 FileLane 窗口操作并核对磁盘、系统数据或实际字节；`UI`=真实窗口检查交互、焦点或导航，但不代表磁盘；`M`=Vitest/模拟桥接；`待`=还需指定设备/人工程序/权限。下表“桌面复测”列标出验证方法，不是本次已经通过的项目数。

| 操作/适用入口 | 操作成功的必要证据 | 快速测试→桌面复测；不能外推的情况 |
|---|---|---|
| 新建空文本、文件夹 | 点击工具栏、更改名称并创建；仅当前栏目录新增；新文件字节数为零、目录为空；另一栏无变化 | basic M→D；重名、取消、无权限需单列，不能只看成功 toast |
| 文件/目录改名 | F2、菜单及工具栏；完整文件名、保留扩展名、可取消；一旧一新、SHA 不变；多选不误改单项 | rename M→D，含网格、详情、右栏、Miller、重名、失焦、watch 期间输入；WebView2 IME 模拟非实体输入法。见[实际报告](../evidence/browser-rename-evidence/README.md) |
| 双栏复制 | 在左栏右键复制到对侧；左侧不变、右侧同名字节一致 | basic M→D；复制文件夹/子树、跨卷/网络路径另测 |
| 双栏移动、撤销 | 右键移动到对侧；源消失、目标同 SHA、两栏自动更新；在活动窗格 Ctrl+Z 后原路径/字节恢复 | basic M→D；多文件部分失败不可上报全部成功 |
| 剪贴板复制、剪切、粘贴 | Ctrl+C/X 后 Windows 文件列表精确等于合成路径；右栏 Ctrl+V；copy 保留源、cut 实际移走；不会两边同时触发 | basic D（空剪贴板）；跨应用 Explorer → FileLane 的真实剪贴板来源、文本粘贴另测；M 的内存回退不是系统剪贴板 |
| 复制路径、名称 | Ctrl+Shift+C 得到完整绝对路径而非省略文案；路径带引号/多选、名称含/不含扩展区分 | basic 真实 CF_UNICODETEXT（空剪贴板）；其他变体/原生权限未实测不标绿 |
| 删除、回收站、恢复 | Delete 后源从 UI 与磁盘消失；按唯一样本扩展名核验系统回收站的原路径及原字节。仅还原完全匹配的合成项目，哈希相同、UI 自动出现 | basic D；**删除不是 FileLane Ctrl+Z 项**。此脚本的还原使用 Windows Shell，不是假称点了 FileLane 的“恢复”按钮。永久删除、网络盘、无回收站必须拒绝/明确确认，普通脚本不执行 |
| 保存失败、冲突、撤销失败 | 同名跳过保留源和目标各自指纹，无第三份；失败不可报成功；失败的撤销操作保留可重试状态 | basic D：复制同名跳过；rename D：撞名失败；M：保留两者、合并、取消、移出文件夹的分页/部分失败/新到文件不误删、Undo 重试。覆盖真实文件、跨卷中断、故障注入另在 disposable volume |
| 解除文件夹、打包进文件夹 | 取消/仅部分成功不动剩余文件；含隐藏和超过一页的子项不漏；最后一项移动后新写入内容仍保留。不能把“移除空目录”当“递归删除”。解包后仅原子移除空包装目录，不进回收站；不是支持自动重建原目录的整笔可逆事务。若原目录已不存在，手工重建后可重试剩余移动的撤销 | basic M 安全合约；宣称物理验收前要跑合成 NTFS >500 项、取消、冲突、最后写入和失败重试 |
| 单选、Ctrl/Shift 多选、框选/反选、导航 | 真核对选择集合、临界拖动、Esc、双击文件夹、空白双击或 Alt+Up；左右栏焦点/选择互不干扰 | basic UI；selection M→UI；分别覆盖浏览、画布普通/焦点区及标题拖动。见[框选历史证据](../evidence/file-marquee-evidence/) |
| 菜单/键盘/输入焦点 | 空白菜单 vs 多文件菜单；编辑名称/搜索时不能删文件或触发预览；Esc 只关闭当前层；两栏不跑两次 | basic/rename M 与独立原生路由；Windows Shell 扩展、Shift 经典菜单、每种第三方“打开方式”需单列 |
| 文件打开/定位/系统 QuickLook | 双击目录进入（不是启动关联应用）；打开文件/在 Explorer 定位要确认实际窗口与目标；Space/F3 唤起外部 QuickLook，保持多选/输入不触发 | basic 目录 UI；canvas 有按键和焦点 M；[QuickLook 专项](SYSTEM_QUICKLOOK.md)有历史外部窗口证据。各机器文件关联、Shell 集成、QuickLook 未安装/不同权限不可外推 |
| 从 Windows 拖入 | 从独立 Windows OLE 源把 CF_HDROP 投到浏览/公共档案，命中正确目标；确认目标副本/集合、源 SHA 不变；非接收区域无写入 | drop M→D 独立进程；[Windows OLE 实测证据](../evidence/external-drop-evidence/)：同级 Medium 权限、150% 缩放，浏览与公共档案副本各核验一次 SHA，共 2/2。合成 DOM/Tauri 通知不算。测试助手不是 explorer.exe；物理 Explorer、不同完整性级别另行验收，不降低系统安全级别 |
| 程序内拖动、向外拖出、画布参考 | 浏览↔档案副本、文件夹/拖入画布建引用按业务分开断言；用户放开前不写盘；拖出须在可控外部接收窗口确认真实路径及内容，不仅检查原生调用参数 | archive/canvas 有 M 与历史[D 混合路线报告](../evidence/public-archive-evidence/README.md)；真正的出站 OLE 接收/资源管理器放下仍需专测，不能用入站证明 |
| 画布内拖入未展开子目录或已展开子分区 | 悬停命中真实子目录路径；松开时先确认，取消不写盘；复制保留源，移动移除源；同名不擅自覆盖；已展开的父子分区自动更新，SHA 与预期一致 | canvas-drop：5 个相关测试文件 33/33（其中新增 7 项），[Windows 原生实际指针与物理临时文件 5/5](../evidence/canvas-subfolder-drop-evidence/README.md)。隔离 Tauri/WebView2 的 CDP 指针输入，不接管真实鼠标；不是 Explorer 入站、触笔或空白画布拖入验证 |
| 外部新建、覆盖、改名、删除、缩略图 | Python/其它进程写临时文件，不手按刷新，UI 自动同步；同名内容覆盖后比缩略图像素，保留选区/坐标 | refresh M→D；[原生证据](../evidence/live-file-refresh-evidence/README.md)。本地 NTFS 不能代表其他电脑、断网、云占位、SMB |
| 项目库索引/离线归档 | 离线项不被冒充可写路径，只移除索引时真实源不变；归档/签出/回存核对工作副本及标志；同步冲突时保留双方，不能宣称真实盘已更新 | 项目库组件 `src/plugins/workspace-library/library.test.tsx`；见[归档同步证据](../evidence/archive-sync-evidence/)；不要用公共档案测试代替项目库 |
| 分组、收藏、标签、快捷档案以及文件工具 | 档案元数据和复制来源不同；压缩/解压、批量改名预览、重复项、文件属性、Shell 跳转、传输续作/取消要按具体功能核对磁盘保全、操作错误和实际状态 | M/专项。不是 basic 已实测项；只有实际涉及时在临时目录执行、有可复核证据才升级为 D |

## 平时怎么选、何时不能放行

1. 修改文本或单一菜单控件：选该区域的 quick。修改共用视图、系统文件命令、native 窗口路由：先 quick，再以用户报告的入口做 native（“浏览能复制到右栏”并不代表“Explorer 可拖入”）。
2. 安全检查优先：合成源/目标都带不同字节；失败后源、已有目标和旁边无关文件的哈希都不能变；不能静默从回收站降级为永久删除。不要用真实项目下的“测试副本”作为根目录。
3. 发布前最少重跑此次实际改动对应的 Windows 路径。若只测过 M、有跳过、需要普通/管理员权限或 Explorer 实际手势而未验证，明确写“未确认”，或阻止该功能的验收，不用其他用例数量抵消。
