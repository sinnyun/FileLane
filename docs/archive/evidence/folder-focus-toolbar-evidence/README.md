# 文件夹顶部工具栏聚焦：隔离 Chromium 回归

日期：2026-12-31（北京时间）。实际运行 FileLane 当前前端（1440×900 Chromium 无头窗口），使用独立 Vite 端口、全新浏览器数据以及合成项目/目录清单，无实际用户文件、设置、桌面窗口或原生工具调用；合成源文件在测试结束后 SHA-256 指纹不变。此轮不是 Windows Tauri/WebView2 原生文件 I/O 测试。

## 复跑

从仓库根目录运行：

    python -B scripts/test-folder-focus-toolbar-browser.py

依赖项目已安装的 Node/Vite，以及现有 Python Playwright、Pillow、psutil、Chrome。脚本复用同仓库浏览器测试宿主；生成一次性的 TEMP 目录并输出路径，自动关闭自己的 Chromium 和 Vite，不关闭实际 FileLane。不会构建 Rust，也不会进行全量测试。

## 结果

最终 10/10 组检查通过，退出码 0。[逐项 JSON](folder-focus-toolbar-results.json)。

- 真实内部自由文件夹和外联主工作台分区，均在**节点上方**的工具栏（不在节点内部头部菜单）显示带图标「聚焦」，与「在浏览中查看」等原按钮共存。实际鼠标点击后正确以目标物理路径打开共享 BrowserWorkspace。
- 实际浏览内容的搜索、独立排序/分组/视图控制、详情列表及双击进入子目录正常。
- 锁定文件夹仍可聚焦浏览；正常画布网格/列表切换、锁定/解锁正常；虚拟组不出现物理文件浏览聚焦入口。
- 复用共享 FloatingPanel：右下真实鼠标拖拽尺寸 898×726→763×601，标题拖拽位置 (249,140)→(324,205)；实际浏览内容保持同一 DOM 实例；关闭按钮/Esc 均能返回原画布，相机与节点矩形不变。
- 原分区省略号菜单仍能打开聚焦；反向「在浏览中查看」仍进入普通浏览工作空间，不是聚焦浮窗。

## 遮挡回归

第一轮恢复聚焦的交互本身已通过，但肉眼检查发现画布左上角的「已折叠容器」提示遮住外联节点顶部聚焦按钮上半部。第二轮实际九点命中检测中，按钮上排三个点命中浮层，另六点命中聚焦按钮。

前端独立调整冲突时的浮层摆放后，最终重跑该按钮九点命中全部通过；该浮层转移到不冲突的位置，并且原「展开」按钮仍可用、隐藏组成员可恢复。不通过提升整个 ReactFlow 渲染器层级来遮挡其他控件。

- [修复前：聚焦上半部被遮挡](baseline-partial-overlay.png)
- [内部选中：顶部聚焦完整](01-internal-selected-top-toolbar.png)
- [内部聚焦：共享浏览区域](02-internal-focus-full-browser.png)
- [内部聚焦：真实详情列表](03-internal-real-details.png)
- [修复后：外联节点顶部按钮无覆盖，折叠浮层避让](04-external-selected-top-toolbar.png)
- [外联目录的共享浏览](05-external-focus-full-browser.png)
- [浮窗实际移动和缩小后](06-external-floating-panel-moved-resized.png)

图片为真实 Chrome 页面截屏，路径是测试用的合成路径（F:\演示资料），没有实际业务资料。
