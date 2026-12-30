# 共享浮窗底座：Windows 实机验收记录

验收时间：2026-12-29 23:36–23:41（UTC+08:00）。开发分支未重新打包或发布。本记录对应设置和文件夹聚焦两种浮窗接入同一个 `core/floating-panel` 底座的阶段；[功能及开发说明](../FLOATING_PANELS.md)另文维护。

## 结果范围

- TypeScript 应用类型检查通过；9 个相关测试文件、**62/62** 测试通过（Vitest 3.55s）。包含共享浮窗、设置、管理员设置、聚焦浏览、原画布聚焦、QuickLook 快捷键、架构和 Cordis 守卫；未运行全量测试。
- 实机：通过 Windows 原生 Tauri/WebView2 开发窗口，不是浏览器中的静态原型。独立随机 Tauri 标识、独立应用配置及 WebView2 目录、独立 Vite/CDP 端口，专门合成文件夹项目。第二次完整原生运行通过，真实设置和外联文件夹聚焦内容均参与；只增量重建隔离调试目标，不签包、不发布。

## 真实交互验收

下列坐标与尺寸为 CSS 像素。原生指针命中被测 DOM 控件，通过 Playwright CDP 真实 mouse down/move/up；未用 DOM `dispatchEvent` 代替实际指针手势。图像的物理像素尺寸会因 Windows 每显示器 DPI 150% 而不同。

| 验收项目 | 设置浮窗 | 文件夹聚焦浮窗 |
| --- | --- | --- |
| 标题拖动 | `(250,95,660,540)` → `(298,132,660,540)`，只平移 | `(249,184.67,619.05,512.94)` → `(296.97,221.68,619.05,512.94)`，只平移 |
| 四边 / 四角 | n、ne、e、se、s、sw、w、nw 全部真实拖动，逐一恢复原矩形 | 相同 8 个控制点均真实拖动，逐一恢复原矩形 |
| 相反边锚定 | 扩展边变化约 24px，另一边固定，非作用轴保持不变 | 扩展边变化约 24px，另一边固定，非作用轴保持不变 |
| 手势 Escape | 鼠标保持按下时取消移动、取消缩放；面板不关闭、不保存预览结果，松鼠标后仍保留原矩形 | 同样连续验证移动、缩放取消 |
| 边界和最小尺寸 | 向四侧拖到边界、最小 **400×280**，继续缩小保持不变 | 限定于画布工作区，最小 **420×300**，继续缩小保持不变 |
| 真实宿主窗口变小 | 实际临时 Win32 测试窗口 1280×840 → 981×621；面板 660×540 保持、坐标夹持至约 `(313,73)`；恢复原宿主后还原保存偏好 | 画布区域约 755×639 → 455×421；面板夹持为约 439×405，完整留在区域内；恢复宿主后还原保存偏好 |
| 关闭、重新打开 | 实际关闭按钮后同一 ID 读回自定义矩形 | 实际关闭按钮后同一 ID 读回自定义矩形 |
| 独立持久化 | `settings` 保存值未被聚焦的移动、缩放覆盖 | `focused-folder-browser` 独立保存；聚焦打开时再开关设置，不移动/覆盖聚焦矩形 |
| 完整 WebView 刷新 | 重建前端页面后，重新打开读取同一保存矩形 | 重建前端页面后，重新聚焦读取同一保存矩形 |

真实宿主缩放只操作该次独立测试配置所设的唯一窗口标题、可核对的私有进程 PID/创建时间及可执行路径，测试完成后恢复窗口大小。不操作用户已打开的其他窗口。

### 首轮发现的真实缺陷与修复复验

初次原生运行中，标题移动、8 个边角均正常；但移动时按 Escape、再松鼠标，设置原生 modal 被关闭，违反取消手势只回退而不关窗的约定。定向模拟测试原先未覆盖完整 WebView2 输入顺序。

共享底座加入原生 `cancel` / Escape 防重复处理和已取消指针手势尾随点击抑制，确保松手时不会误触外侧遮罩，并新增对应事件序列定向回归。第二次真实原生运行同时检查：Escape 前正在拖动、Escape 后仍按住鼠标时面板可见且拖动态解除、松手后仍可见且矩形/存储值恢复。设置移动和调整大小、聚焦移动和调整大小四组均通过。

### 原有内容与数据

- 设置：左侧“程序”页面和实际权限状态可见；输入“管理员”搜索获得原有管理员开关；文字输入框的鼠标拖选没有误移整个窗口。验收未切换管理员权限、没有 UAC、没有改系统设置。
- 聚焦：真实外联文件夹文件名和实际路径；网格与详情切换、框选文件、空白双击返回物理父目录、双击真实子目录返回原外联目标；内容由原 `BrowserPane` 渲染，而不是新造文件列表。移动及缩放期间保留原界面内容和导航功能。
- 聚焦调整尺寸后，在真实图片卡片右键“快速预览”，安装的 Windows QuickLook 实际显示外部窗口 `QuickLook - 120×80: 聚焦图片.png`（合成 PNG），FileLane 内置预览没有打开。该版 QuickLook 同路径 Toggle 报成功后窗口仍可见，验收仅对匹配原合成标题、PID、HWND 的这一独立预览发送正常关闭消息；已确认无遗留可见 QuickLook 窗口，原后台 QuickLook 进程保持。没有改 QuickLook 配置或安装软件。
- 仅执行两面板交互时，原画布相机、节点 ID/位置/尺寸、文件夹手动焦点标记均不变（此合成项目没有关系连线，未单独验其它关系重绘）（另行测试物理宿主尺寸变化时允许正常画布区域重排）。10 个合成源文件相对路径与 SHA-256 在测试结束后逐一保持不变；未修改真实用户项目文件。

## 证据截图

三张图是实际原生 UI 仅面板矩形的局部截图，不是设计原型或重建画面；文件夹及文件名都是 Temp 下本次独立合成目录，未包含真实业务/项目文件或其他资源管理器侧栏。标准 Windows 临时目录路径在实际地址栏内。第一轮失败诊断图没有加入项目，也没有保留全屏私人路径图。

| 图片 | 真实场景 | 物理像素 |
| --- | --- | --- |
| [设置自定义尺寸](floating-01-settings-custom.png) | 移动、8方向尺寸变化与最小限制后，自定义设置面板 | 992×812 |
| [聚焦文件夹自定义尺寸](floating-02-focused-browser-custom.png) | 真实外联目录，自定义聚焦窗口的网格内容与工具 | 930×771 |
| [前端页面重载后重新聚焦](floating-03-focus-geometry-reloaded.png) | 同一位置及尺寸读回，实际详情视图 | 930×771 |

## 以后怎么复验

在 Windows 项目根目录执行，只需要与现有原生脚本相同的 Python `playwright`、`psutil`、`Pillow`，以及本地 Bun/Node/Rust 开发环境。先关闭自己的正常 FileLane 和其他 Rust 构建（脚本本身会检查这些进程，若发现正在使用的正常实例就安全跳过，不会去结束用户进程）。

```powershell
bun x --no-install tsc -p tsconfig.app.json --noEmit --incremental false
bun run test:web src/core/floating-panel/floating-panel.test.tsx src/core/__tests__/settings.test.tsx src/core/__tests__/admin-mode-settings.test.tsx src/core/__tests__/focused-folder-browser.test.tsx src/plugins/__tests__/folder-browser-focus.test.tsx src/plugins/ui-quicklook/logic/hotkey.test.ts src/core/__tests__/architecture-guard.test.ts src/core/__tests__/cordis-guard.test.ts src/core/__tests__/cordis-runtime.test.ts
python -B scripts/test-floating-panels-isolated.py
```

- 原生脚本使用 [test-folder-focus-isolated.py](../../scripts/test-folder-focus-isolated.py) 的隔离入口；真实夹持、关闭及重开、WebView 完整重载、源文件指纹均为自动断言。成功将仅合成的三张面板截图存入本目录，临时项目默认安全清除。如不测试外部 QuickLook，可加 `--skip-system-preview`；脚本也会在已有可见 QuickLook 时避免触碰它。
- 如需查失败诊断，可加 `--keep-fixture` 保留这次唯一 Temp 目录；其中原始故障图只供本地排障，不应加入发布仓库，诊断完成后精准清理。此次两次运行的临时目录都已清除，独立 FileLane/Cargo/Rustc 进程均退出。
- **未验证边界：** 完整 WebView 刷新不等于退出整个应用后使用同一 profile 的冷进程重启。测试已覆盖独立 localStorage 读回和前端/kernel重建；没有宣称完成跨冷进程/安装后真实用户配置验证。没有重新构建正式发布包，没有系统管理员权限验证或改动用户偏好。原生测试用独立 dev 应用，不作用于正常程序。

## 本阶段相关文件

- 共用底座：`src/core/floating-panel/{FloatingPanel.tsx,floating-panel.css,geometry.ts,service.ts,index.ts,floating-panel.test.tsx}`；Cordis 注册与类型：`src/core/kernel/{kernel.ts,types.ts}`。
- 设置迁移：`src/plugins/ui-settings/{index.ts,settings.css,components/Settings.tsx}`。
- 聚焦迁移及测试：`src/plugins/workspace-reactflow/{index.ts,components/FolderBrowserOverlay.tsx,components/FolderBrowserOverlay.css}`、`src/plugins/__tests__/folder-browser-focus.test.tsx`。
- 实机复验：[scripts/test-floating-panels-isolated.py](../../scripts/test-floating-panels-isolated.py)，本报告及三张局部实机证据。
