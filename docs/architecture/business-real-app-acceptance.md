# FileLane 真实 Windows 程序：业务扩展、文件与工作室验收

对象：2027-01-02 FileLane `60588a4` 的原生程序，与本轮修复后的实际 Vite 前端。真实 Tauri / Windows WebView2 / 原生 IPC，**不 mock IPC，不使用用户实际数据或输入桌面**。最终 **113/113 项真实定向检查通过**，25/25 已声明扩展能力通过；第四轮3次及两个最后定向轮次都实际正常退出、无私有残留。

## 复测入口

在仓库根目录运行（已安装 Rust/Bun/Node/依赖、WebView2、Python psutil/playwright/pywin32）：

```powershell
python -B scripts/test-architecture-real-app.py prepare
# 使用上一步返回的唯一 PRIVATE_ROOT
python -B scripts/test-business-real-app.py build --root "<PRIVATE_ROOT>"
python -B scripts/test-business-real-app.py run --root "<PRIVATE_ROOT>"
```

- 仅构建一个专用 FileLane debug binary；与已存在 Cargo 中间缓存共用、最终产物独立，`--locked --offline`。本轮23.23秒；SHA256 `b0af12834ae5014726ce23e0f1a4ea0062da74bc926f249288080f3bee3b2cce`。普通 `target/debug/filelane.exe` 前后 SHA256 完全相同。
- 程序标识、应用配置、缓存、WebView2 profile、managed tool 环境、素材/项目均为唯一 PRIVATE_ROOT。非输入 Windows Desktop，检查真实 PID 的 HWND 属于私有桌面；不切换系统输入桌面。CDP 仅绑定 localhost。
- 四个验收模块由同一个程序依序运行：`architecture-real-app-extension-cases.py`、`architecture-real-app-file-cases.py`、`architecture-real-app-studio-cases.py`、`architecture-real-app-package-cases.py`。每项独立记录，实际 ZIP 均源于相邻独立扩展仓库的本地 staging/dist。
- 原生系统文件选择器未在该隔离桌面安全自动化，不能宣称安装的原生对话框已验证。使用实际 `extension-host:install` IPC 安装 ZIP、检查默认停用、实际设置页面刷新/启停及工作区用户操作。未调用 mock 或绕过安装验证。
- 若测试中断，`reset-attempt --root "<PRIVATE_ROOT>"` 只在已确认本测试进程清理完毕时归档自己的旧数据并清空专用配置；`resume-ui --root "<PRIVATE_ROOT>"` 复用该私有配置和已有包，仅补失败/缺失的 UI 项。已得到3次正常自然关闭后，可加 `--single` 补一次最后的 UI 修复，不重复 Cargo 或全包能力。旧尝试、失败截图和真实诊断均保留。

## 覆盖矩阵

| 区域 | 定向检查 |
|---|---|
| 原计划基线 | 20：项目打开、五工作区各3轮、真实重命名／外部变更监听、前端和后端宿主独立停启 |
| 扩展 UI | 24：实际两个专业检查器和工具在浏览／项目／资产库／项目库；两文件批量字段、损坏/混合选取、旧SVG、Hash、启停及原件不变 |
| 文件交互 | 13：浏览双栏/多选/新建/改名/复制/移动/冲突/单文件永久删除、真实缩略图像素与刷新、外联及聚焦、合成原件 |
| 工作室 | 9：PDF真实载入、缺失页／超限提醒、双版本；M3真实安装及扫描、内外置 parity、错误保留/回退、两模板动态切换及真实批产 |
| 独立包原生 | 43：9包实际安装／启用、25/25 manifest 声明能力、更新/取消/背景/清理、21合成源SHA |
| 追加 | 快速画布/浏览隐藏6轮、真实状态持久化及2次重启验证，共4项 |

最终 113/113，结果由 [最终实际报告](business-real-app-evidence/real-app-report.json) 保存，34份扩展工作区现场证据位于 [extensions/](business-real-app-evidence/extensions/)，工作室证据位于 [studio/](business-real-app-evidence/studio/)。核验入口与测试事实分开记录；历史诊断不计入通过数，不用 mock 替代真实操作。

### 真正发现的界面问题及修复

1. **隐藏画布黑屏**：[实际 React 异常](business-real-app-evidence/diagnostic-react-black-screen.json)、[黑屏截图](business-real-app-evidence/diagnostic-react-black-screen.png)。隐藏工作区零尺寸相机 fit 产生 NaN，MiniMap 选择器不稳定并触发 React maximum update depth，使 `#root` 为空但原生 IPC 仍可用。修复为隐藏时取消相机动作、恢复最后有限 transform 并保护相关渲染；真实应用快速切换6轮，无 NaN/React exception。
2. **审阅 PDF 生成键被收集篮覆盖**：[实际遮挡](business-real-app-evidence/diagnostic-pdf-shelf-overlap.png)。修复布局，保留收集篮可见；实际按钮与收集篮命中矩形不重叠，中心点击确实命中。真实生成 v1/v2：请求6页、缺失1页，输出5页A3横版、各2,131,567 bytes，旧版本及源 SHA 未改变，警告完整。
3. **外联节点靠左时顶部聚焦按钮被左栏截获**：[真实原问题截图](business-real-app-evidence/diagnostic-focus-toolbar-left-rail.png)、[已实际创建/保存外联的截图](business-real-app-evidence/external-folder-reference-persisted.png)。修复共有 NodeToolbar 的真实画布边界限制、横向溢出处理。第六轮复用已持久化真实外联：画布X边界241–995px、工具栏249–818px，9个可交互采样点命中正确；直接点击原顶部聚焦按钮成功，实际读取绿色缩略（绿色像素占81.2%）、来源SHA逐项相同。见[修复后的完整工具栏](business-real-app-evidence/files-focus-toolbar-clamped.png)、[实际聚焦悬浮浏览器](business-real-app-evidence/files-focus-browser.png)、[实测坐标及SHA](business-real-app-evidence/real-file-focus-retest.json)。未以标题栏备用按钮代替验收。

首次诊断尝试还暴露了测试脚本自身的问题（如私有系统文件选择器未完成、批量显示按视觉文件顺序、Playwright once监听自动解绑、隐藏组件同名输入、项目卡片异步出现、下拉菜单未展开）。这些通过更准确地模拟用户操作、保留原失败以及重新检查真实磁盘结果解决，不归咎产品。

## 实际启动及资源观测

同一专用 binary。第2次诊断轮冷 WebView+Vite 启动 shell/IPC 为 4,982.57ms；最终3个生命周期样本均为相同已安装9包 profile 的暖启动。第一个暖样本同时有新 Vite 缓存，因此比另外两轮长。不是正式安装版冷/暖 A/B。

| 项 | 暖1 | 暖2 | 暖3 |
|---|---:|---:|---:|
| 启动 → CDP | 475.86ms | 474.58ms | 483.67ms |
| 启动 → 真实界面及IPC可用 | 6466.71ms | 1995.42ms | 1962.18ms |
| 启动 → 独立扩展命令可用 | 6478.94ms | 2887.12ms | 2860.65ms |
| 点击自己的窗口关闭 → 退出 | 404.18ms | 531.20ms | 531.01ms |
| 子进程自然退出观察 | 2031ms | 1875ms | 1719ms |

三次 exitCode0；测试拥有的程序/子进程树及唯一 WebView2 profile 对应进程自然归零。真实设置中9安装／8启用／1停用状态，宿主两个开关及M3扫描器选择在二次重启后保持。第五轮仅 PDF/外联定向复测，自然退出307.09ms；第六轮最后顶部聚焦实际定向复测，自然退出412.32ms。两轮 exitCode0、自然进程残留0，均不重复计入上表。第六轮控制台只有开发favicon 404，无 React pageerror 或 NaN；之前合成坏JPEG/不支持模板缩略资源的404也保留在原报告，不能宣称全程无任何控制台提示。

9个空闲1秒采样：真实进程树单核CPU中位0.0%（范围0–39.78%，有初始化短时峰值）；根进程 RSS 中位46.56MiB（46.26–59.47），含WebView2工作集合计603.2MiB（572.22–607.84），固定7个子进程。工作集相加可能重复共享页；一次自测不等同正式版长期运行或性能提高百分比。

## 未验证边界

第三方应用/真实用户磁盘/实际生产档案/系统输入桌面均未操作。真实 Win32 文件选择器及 Explorer 跨进程拖拽、系统剪贴板、跨权限操作不是本次通过项；TraceDraw 外部编辑器及 MCP 被私有环境明确隔离（真实 status installed=false），模板扫描与批产使用实际本地 Pipeline。网络安装/正式发布包性能、长期 CPU/内存、特殊硬件也没有声称验证。报告记录本机实际诊断与自测，不是所有可能文件格式与交互的数学证明。
