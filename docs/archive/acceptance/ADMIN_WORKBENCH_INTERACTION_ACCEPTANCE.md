# FileLane 0.1.3：管理员启动与工作台交互验收

验收环境：2026-12-29，Windows 本机，独立 Tauri 测试身份和临时合成项目（未运行用户普通软件实例）。本阶段没有操作用户实际项目库、真实启动偏好、账户或 UAC 策略。

## 定向代码验收

- TypeScript 检查通过；管理员设置及近邻文件，工作台几何/分隔/颜色/边框/轮路由，浏览和画布文件框选/拖放相关的 20 个测试文件共 133/133 通过（2026-12-29 21:17）。
- 管理员启动 Rust 5/5（默认关闭、隔离偏好落盘、IPC、同账户/单次启动条件、内部参数和 Windows 实际 token 探测）；项目库防删锁近邻回归 12/12，真实管理员助手测试此前单独通过，详见 PROJECT_LIBRARY_LOCK_ACCEPTANCE.md。
- 静态内嵌首次 release 构建真实成功（5m49s，20:58，旧版本阶段）。最终 0.1.3 静态发布门结果见文末。

## 真实 Windows 管理员启动设置

测试专用应用使用独立随机 identifier，第一次写入前从真实 Tauri 后端核对配置目录必须是当前唯一测试身份对应的系统配置目录。实际两次不同的开发版进程：

1. 新独立配置默认关闭，实际 Windows 当前进程为普通权限。
2. 点击管理员启动开关，实际配置写入 `{"enabled":true}`，UI 真实显示普通权限未变、提示使用正式版或 start-static.bat 重启。
3. 完全退出第一个独立进程、启动同一测试身份的第二个新进程，实际读回已开启状态。
4. 点击关闭，实盘写入 `{"enabled":false}`，当前权限仍为普通。测试专用配置和临时运行目录已清理。

截图：`docs/admin-mode-evidence/` 下 01–04 四张（独立项目首页+设置，避免真实浏览列表）。

本机管理员 UAC 授权行为不是此新开关的两次真实 UI 测试对象：Vite 开发版按设计不请求管理员启动。静态正式版的新应用整体 runas 重启没有用真实用户配置或无法可靠回收的高权限 GUI 做试验；启动逻辑和实际 token 单测已通过，且之前项目库独立 Windows runas 助手有 12 个合成项目实测。人工 UAC 拒绝、凭据、不同账户和实际高权限 GUI 隔离重启仍是不同场景，不宣称已试。若 Windows 仍需授权，必须由用户自行确认，不绕过。

## 真实工作台布局、边框、拖动尺寸和滚轮

0.1.3 当前源的独立真实 Windows Tauri 窗口加载同一个合成布局。上排 A、B 并排，下排 C（外联文件夹），另有独立节点、原有一条关系，以及 A 内真实子、孙目录。

| 操作 | 真实结果 |
| --- | --- |
| 初始布局 | A=(0,0,560,330)，B=(576,0,424,330)，C=(0,346,1000,274)，一级两处间隔均为 16 |
| 双击子目录 H | A 尺寸和位置不变，B x+320且大小不变，C完全不变，新增 H宽320，主容器宽+320 |
| 再双击孙目录 | A、H大小保留，B x+640且大小不变，C不变 |
| 收起H、再展开H与孙目录、再收起 | 回到原始 A/B/C 坐标和宽高；子孙稳定 ID 经再次打开验证；关系、自由节点、相机和每个文件夹缩略图配置不变 |
| 真鼠标拖右边界 | 主容器宽增 83.3333333333 世界单位；只右边缘 B、C 的宽变化，A不动 |
| 真鼠标拖下边界 | 高增 62.5 世界单位；只有下边缘 C 高变化，A、B 不动 |
| 真鼠标拖右下角 | A/B/C 的 6 个宽高倍率都等于 1.07566560976（浮点误差范围内），固定一级间隔16不变，缩略图和相机不变 |
| 边框 | 普通实体线、外联虚线、同项目嵌套引用点线；标题/家族识别与外联标签保留。单边框在本机 DPI 1.5 的 computed width 0.666667 CSS px（一物理像素），内框 0，无额外 outline/shadow/参考伪环 |
| 滚轮 | 主内容实际 overflow，正常滚至头/尾及额外滚轮均不改画布缩放；同节点没有 overflow 的焦点区域仍缩放；Ctrl 显式缩放仍正常 |

所有上述手势实际操作程序里的元素，没有 js 直接调用布局 handlers。相机矩阵、关系、独立节点及实际项目持久化数据均核对。证据：`docs/workbench-geometry-evidence/` 01–10（亦保留早期首次展开截图）。

## 真实文件框选与双击导航

另一个合成工作区真正启动双栏浏览：

- 左栏真实空白拖矩形，覆盖两张卡，真实选择集一致；Ctrl 再框一个非选中项，选中集扩展。Esc 取消保持之前选中集，右栏无变化。
- 左栏真实空白双击返回自己的实际父目录、右栏标记和目录不变；随后实际目录卡双击进入子目录，正常行为保留。
- 本地合成文件夹中的主容器分区与普通 FolderNode 均以真实空白拖矩形，选中预测两张文件卡，父节点与其他节点的坐标、尺寸、相机矩阵不变。
- 普通 FolderNode 的标题仍可实际拖动整个节点，节点坐标改变但尺寸及相邻主容器不变。
- 组合测试原始 73 个合成源 path + SHA-256 手工与生成基线逐一核对一致；独立画布补测的全部源文件也由 runner 前后比较通过。
- 根目录不能上返、列表等非网格模式、文件卡原拖放与双击、Shift/Ctrl/Meta 与取消规则由新增相关单测覆盖。真实用户文件、外部应用打开动作及系统根目录浏览未用于此测试。

证据：`docs/file-marquee-evidence/`：01–03 双栏，04–06 主容器/自由节点及标题拖动图。所有私有测试目录都精确清理，未终止任何实际用户 FileLane。

## 后续复测命令

从 FileLane 项目根打开 PowerShell：

~~~powershell
bun run typecheck
bun run test:web src/core/__tests__/admin-mode-settings.test.tsx src/core/__tests__/settings.test.tsx src/core/__tests__/file-browser.test.tsx src/core/__tests__/file-browser-marquee.test.tsx src/shared/marqueeSelection.test.tsx src/plugins/__tests__/folder-workbench-runtime.test.ts src/plugins/__tests__/folder-wheel-routing.test.tsx src/plugins/__tests__/folder-reference-marker.test.tsx src/plugins/__tests__/folder-blank-drag.test.tsx src/plugins/__tests__/folder-grid-selection.test.tsx src/plugins/__tests__/folder-grid-transfer.test.tsx src/plugins/__tests__/folder-focus-runtime.test.tsx src/plugins/feature-folder-workbench/logic/adjacentGeometry.test.ts src/plugins/feature-folder-workbench/logic/proportionalResize.test.ts src/plugins/feature-folder-workbench/logic/layout.test.ts src/plugins/feature-folder-workbench/logic/layoutGap.test.ts src/plugins/feature-folder-workbench/logic/folderColors.test.ts src/plugins/feature-folder-workbench/logic/sourcePaths.test.ts src/plugins/feature-folder-workbench/components/WorkbenchLayer.test.tsx src/plugins/feature-folder-workbench/components/workbenchChrome.test.tsx
cargo test --offline --manifest-path src-tauri/Cargo.toml --lib core::admin_mode -- --test-threads=1
~~~

真实界面复测（需要项目现有 Windows Bun/Rust，Python playwright/psutil；不能与正常 FileLane 或其它 Cargo 构建争抢）：

~~~powershell
python scripts/test-admin-mode-isolated.py
python scripts/test-workbench-geometry-isolated.py
python scripts/test-file-marquee-isolated.py
# 或在同一个独立窗口合并后两个，以减少重复构建：
python scripts/test-workbench-geometry-isolated.py --with-marquee
# 仅补测画布框选：
python scripts/test-file-marquee-isolated.py --canvas-only
~~~

验收程序根据真实 DOM 坐标选择空白和按钮，不是假造坐标；每次创建新的独立身份或数据目录。正常程序正在运行就跳过，成功只清理本次特定私有目录；失败保留临时诊断路径。

## 后续新增：文件名、版本组、聚焦联动与系统 QuickLook

最终新增定向门：TypeScript 通过；15 个相关文件共 77/77（包括共享省略、版本组、焦点、反向、系统快捷键、矩形取消及 Cordis 守卫）。真实设备发现窄详情列表按旧固定列宽把名称挤到 0，窄修后再检查 TypeScript + 3 个浏览文件 33/33 全过。与上面的133项是不同阶段的重叠筛选，不累加成独立测试数量。新增 Rust系统QuickLook 4/4、管理员启动复查5/5。

### 文件名中间省略

- 真实浏览双栏测试长中文、英文混合文件名在窄/宽网格及详情/列表；视觉中间省略保留首尾、完整扩展名；扩大缩略设置后露出更多内容。较窄详情名称列修复后实际可见，其他列仍保留。
- 文件夹画布真实普通与手动焦点区、独立物理文件节点均通过。调整其缩略设置与画布缩放后仍是中间省略，原路径/实际标题及可访问 full name、tooltip 原值不变。
- 新共享选择辅助函数的 Esc 监听限定到真实聚焦视口。相应浏览与画布框选取消均重新做过实际鼠标/键盘验收。证据位于 `docs/filename-ellipsis-evidence/` 的 01–07。

### 真实版本组

没有手写虚假分析对象。原生应用实际后端分析专用“导图”目录三份生成的有效 PDF（…v1.0.pdf、…v2.0.pdf、…v3.0.pdf）；本地真实 intelligence-snapshot.json 产生两条 version 关系，以 v3.0 为主、其余两项为隐藏版本。

实机切换默认折叠一张卡 → 同框展开三张真实独立卡；以真实外框几何校验卡片全部在框内（边框采用一次 inset 绘制），独立路径/卡片键不变；调整缩略设置后重新打开项目仍为同框方式。真实 Ctrl 单独/多选并从组内拖出其中一个文件到空白画布，实际增加正确原路径的引用节点，源文件路径和 SHA-256 全部不变，原节点尺寸等不被改动。

保存两张关键合成截图：`docs/version-group-evidence/version-01-real-folded.png`、`version-02-first-frame-native.png`（默认折叠和真实同框）；完整交互及源文件证据由原生 runner 和验收记录支持。复测脚本：`scripts/test-version-group-framed-isolated.py`。

### 真实文件夹聚焦浏览与反向联动

原生独立画布的实际外联 FolderNode 菜单「聚焦」打开真实中央 BrowserPane，起始目录为原物理 sourcePath。浮层内使用相同实际文件视图的鼠标框选、真实空白双击上一级、文件夹双击重入、详情/网格、文件右键快速预览。关闭后原画布相机、文件夹与其他节点坐标/尺寸、手动焦点文件 mark、源文件均保持。真实10个合成源文件路径和SHA逐一核对未变。

普通浏览的原有标签路径经浮层导航后仍原样。实际单选画布真实外联FolderNode后点击浮动按钮「在浏览中查看」，切换主浏览，并增加全新标签指向实际 sourcePath；回切旧标签仍是原目录，再切回项目画布，原相机和全部节点保持。不是伪造另一个浏览功能或把焦点浮层导航污染主标签。

证据 `docs/folder-focus-browser-evidence/`：01 真实浮层、04 真实右键菜单、06 返回原画布、07 新旧真实标签。本地虚拟非folder组原有聚焦行为有专项覆盖；原生 fixture 的虚拟组按钮被既有连线图例遮挡，本次没有为测试强迫点击，不声称已实机重复旧组焦点。

### 系统 QuickLook 真机测试

先确认本机确有 QuickLook 4.5.0，且非沙箱实际测试进程看到已经存在背景 QuickLook，没有可见用户预览。全程没有结束该原有背景进程、不安装软件、不改实际配置、不查看或打开用户实际文件。使用独立源目录实际生成的120×80合成PNG。

四种真实操作分别实际打开了外部 QuickLook 进程的可见窗口，窗口标题均为 `QuickLook - 120×80: 聚焦图片.png`：

1. 焦点浏览真实右键「快速预览」。
2. 主浏览真实选中文件后 Space。
3. 画布实际单选独立物理图片节点后 Space。
4. 文件夹节点内部真实单选文件卡后 Space。

四种验证都确认旧 FileLane 内置 QuickLook host target 始终为空，没有静默退回内置弹窗。普通浏览搜索输入中的 Space 不触发预览；画布清除选择后真实按住 Space + 鼠标拖动仍平移画布，保持原快捷功能。源码中的多选/重复键/修饰键/虚拟路径/输入防误触通过专项逻辑和模拟 IPC 测试。实际文件路径和SHA未变。

实际外部服务的关闭行为：独立图片节点的第二次同路径 native Toggle 真正关闭了外部窗口，其他三种场景的同路径请求返回 sent:true 但已打开窗口仍可见。为清理仅本次合成预览，验收辅助脚本核对完全相同的可见窗口标题、PID和HWND且唯一窗口，再发送该窗口正常关闭消息，实测关闭。没有关闭其他窗口、没有结束预先存在的后台QuickLook。返回 sent 仅是 Windows 真实命名管道接受，不代表一定渲染或一定关闭；这次打开通过外部窗口自身标题和真实尺寸另行确认。不同QuickLook版本或未安装环境未实机覆盖，未安装拒绝明确提示且不允许自动fallback。

### 新增复测入口

~~~powershell
python scripts/test-filename-middle-ellipsis-isolated.py
python scripts/test-version-group-framed-isolated.py
python scripts/test-folder-focus-browser-isolated.py
# 组合独立的真实场景，减少重复构建：
python scripts/test-filename-middle-ellipsis-isolated.py --with-version-group --with-focus-browser
# 仅复查当前最核心的Canvas文件Space（真实系统服务只预览合成文件）：
python scripts/test-folder-focus-browser-isolated.py --canvas-space-only
cargo test --offline --manifest-path src-tauri/Cargo.toml --lib core::system_quicklook -- --test-threads=1
~~~

QuickLook 启动只在当前使用者允许、系统真实安装且没有其他可见预览的情况下测试，不安装应用、不关闭用户已有预览或背景服务。独立测试环境、文件、应用数据只在各次专用临时目录生成。

### 截图隐私说明

浏览框选和文件名浏览证据是原生实际截图的中央合成区域裁切（不含用户真实驱动器、网络共享侧栏、地址条）；反向标签保留中央真实 tab strip，聚焦证据是独立合成浮层或合成画布。未绘制或伪造界面内容。无原始含真实网络共享信息的全窗口浏览诊断截图、真实用户文件、权限配置或 QuickLook 用户预览图片加入项目证据。原始临时诊断目录已按实际唯一目录清理。项目内文件权限、实际合成路径/哈希等其他证据由测试记录核验，不需公开个人机器的硬盘信息。


## 最终静态发布门

最终 0.1.3（2026-12-29 21:59:17）以项目 start-static.ps1 的等价实际命令完成：

- bun run build：3个架构相关文件36/36；TypeScript 与 Vite 生产构建通过（896 modules，1.18s；已有大包体警告不阻塞构建）。
- cargo build --release --offline --manifest-path src-tauri/Cargo.toml --target-dir src-tauri/target --features custom-protocol：通过，缓存后的本项目增量55.21s。
- src-tauri/target/release/filelane.exe：45,102,080 bytes。
- SHA-256：E133045E2651BDCABCC4492C8DF7B995ED39FF3EA8E4C874BAE4F29CFC1C1587
- 已确认构建期间检查范围内源码输入没有变更，保存静态一键脚本原设计成功构建标记。按照脚本实际时间戳判断，当前 warm-start 不需要重新构建（仅计算计划，没有启动用户正常程序）。
- 此验收未执行真实用户程序管理员重启、正式安装或 Git 写操作；发布和远端流水线另由主任务协调验证。
