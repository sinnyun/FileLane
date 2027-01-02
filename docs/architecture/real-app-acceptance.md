# 真实 Windows 应用入口与插件架构验收

日期：2027-01-02。本轮当前源码基线 `b63e620`＋整合中的改动。**真实 Tauri 调试应用、WebView2 与本地 Rust IPC**，不是模拟 IPC 或纯 Web 页面；没有使用正常用户配置，也没有直接操作用户桌面。最终 20/20 项功能检查、3/3 次真实启动与正常退出。附录 [实际测量原始 JSON](real-app-acceptance-metrics.json)。

## 如何复跑

在 FileLane 仓库根目录，已安装现有 Rust/Bun/Node 依赖、Windows WebView2、Python 的 `psutil`、`playwright` 和 `pywin32` 后执行：

```powershell
python -B scripts/test-architecture-real-app.py prepare
# 从上一步复制打印的 PRIVATE_ROOT（必须是专用 TEMP 目录）
python -B scripts/test-architecture-real-app.py build --root "<PRIVATE_ROOT>"
python -B scripts/test-architecture-real-app.py run --root "<PRIVATE_ROOT>"
```

[验收脚本](../../scripts/test-architecture-real-app.py) 使用真实项目入口（Native FileLane debug exe + 同一 Vite 开发源码），一次编译产生专用真实 exe、lib 测试和三个现有集成测试二进制。使用当前 Cargo 稳定版分离 `CARGO_TARGET_DIR`（最终产物私有）和 `CARGO_BUILD_BUILD_DIR`（原仓库已缓存中间产物），从 `src-tauri` 目录使用项目已有链接配置，`--locked --offline`。本次只有 FileLane crate 编译，耗时 51.45 秒，普通共享 `target/debug/filelane.exe` 前后 SHA256 一致；不再为每个测试单独 Cargo 构建。

生成的真实应用 exe SHA256：`7cc69876dce58cc15df0ee9b5e81e264aa728aefb6fe67c0add26b351f9be446`。脚本保留 Cargo stdout/stderr、产物清单、每个私有进程日志和实际 JSON；后续可以从私有产物清单直接运行原生测试二进制。**不要用普通 start-dev 脚本做这个测试**（它会处理同端口的其他进程）。

隔离措施：

- Native binary 内嵌唯一私有 app identifier、私有配置目录及随机 localhost Dev URL，运行后通过真实 `host:get-info` 再验证 cache/config 在 TEMP 内。测试输入文件、工作区、浏览状态和偏好均在该根目录；启动前只种子化本测试的前端和后端宿主开关。
- Windows 单独的非输入 Desktop，`CreateDesktopW`＋指定 `STARTUPINFO.lpDesktop`，从不调用 `SwitchDesktop`。用 `OpenInputDesktop` 核对未切换，用 `EnumDesktopWindows` 核对真实 app HWND 属于隔离 Desktop。每轮启动都验证通过。即使 WebView2/Win32 标记某些窗口可见，它也只存在于非输入 Desktop，非用户正在使用的实际桌面。
- 客户端经 localhost CDP 调试真实页面。不会获取、点击或关闭当前用户 FileLane 或其他程序；兜底只处理本测试创建且 PID＋创建时间吻合的进程树。先按程序内关闭入口正常退出，再观测子进程与唯一 profile 匹配的 WebView2。
- 测试不启动外部编辑器、不安装真实扩展或改真实资产库。设置目录页可能按现有产品行为读取官方远程目录，但不执行安装/更新。

## 实际启动和资源观测

相同私有 exe、同一 Vite 服务。第 1 次使用新的 WebView2 user data 与 Vite 缓存，后两次在相同 profile 重开。应用测试路径和开关是独立种子数据。此表不包含 Cargo 构建和 Vite 进程启动等待；冷样本包含真实开发服务器依赖转换，不能等同正式发布版启动。

| 项目 | 冷 1 | 暖 2 | 暖 3 |
|---|---:|---:|---:|
| 私有进程启动→WebView2 CDP 就绪 | 488.87 ms | 457.77 ms | 465.55 ms |
| 启动→默认浏览界面和实际 host IPC 可用 | 5258.82 ms | 1906.38 ms | 1904.84 ms |
| 启动→真实 extension-host:list 可用 | 5290.56 ms | 1910.79 ms | 1908.63 ms |
| 点击程序关闭→正常进程退出 | 281.85 ms | 429.08 ms | 416.18 ms |
| 退出后等待观察私有进程树归零 | 2359 ms | 2047 ms | 1890 ms |

三次 Tauri 退出码均 0，全部自然完成；最后属于该测试进程树的残留和该私有 profile 对应的 WebView2 进程数均 **0**，没有用强制退出冒充正常清理。先前脚本调试曾观察到私有 CDP 子进程未在 5s 内自然消失，最终复跑延长观测上限为 15s，同一标准下三次自然通过。

空闲观测：界面＋Native IPC 已就绪后先等 2s，每轮获取 3 个连续 1s 样本（共 9 个）。累加实际 FileLane 和 WebView2 子进程的 CPU 时间，以一个逻辑处理器为 100%；工作集 RSS 合计可能重复计入共享页，因此不能当作唯一物理内存。

| 资源 | 样本 | 中位 | 最小／最大 |
|---|---:|---:|---:|
| 进程树 CPU（单核百分比） | 9 | 0.0% | 0.0%／36.42% |
| FileLane 根进程 RSS | 9 | 53.70 MiB | 48.53／53.76 MiB |
| 含 WebView2 的工作集合计 | 9 | 598.53 MiB | 579.02／606.93 MiB |
| 进程树子进程 | 9 | 7 | 7／7 |
| 全系统 CPU（所有逻辑核） | 9 | 10.8% | 6.8%／26.0% |

CPU 仍有初次渲染/后台初始化的短时波峰；不宣称绝对 0% CPU 或长期无泄漏。上述为这一台真实电脑的调试基线，没有同构正式发布版 A/B，不能据此宣称比旧版本快多少。

## 20 项真实应用检查

- 用实际项目入口加载仅包含测试数据的项目画布、关闭项目后回到首页（2 项）。
- 真实 WebView2 控件切换 浏览／项目／项目库／资产库／工作室 各三轮，检查实际 DOM 目标可见、工作区按钮 pressed（15 项）。每次检查中位/范围：
  - 浏览 122.41 ms（89.81–158.99）。
  - 项目 110.45 ms（85.26–359.07）。
  - 项目库 185.19 ms（115.00–189.88）。
  - 资产库 77.95 ms（73.66–198.65）。
  - 工作室 102.13 ms（67.24–109.16）。
- 真实浏览文件卡片 F2 重命名含中文、空格、Ω 的 NTFS 合成文件：323.17 ms，旧路径不再存在、目标正确、内容 SHA256 不变（1 项）。
- 从应用之外写入临时目录新文件，无手动刷新，真实文件卡片 893.33 ms 出现（1 项）。
- 从设置的**插件管理→内置**实际点击前端 `feature-extension-host` 及原生 `extension_host` 的独立偏好开关，各 3 次停启（1 项，内部共 12 次 UI 操作）。每次检查 UI 异步确认、真实宿主状态；前端停用不改原生开关，原生停用后直接真实 IPC `extension-host:list` 必须返回未注册、启用后恢复，不能只看 checkbox 结果。整个过程内无已安装包。

| 宿主开关 | 停用 1/2/3（ms） | 启用 1/2/3（ms） |
|---|---|---|
| 前端 | 215.78 / 168.88 / 192.45 | 204.90 / 174.74 / 211.08 |
| 原生 | 962.82 / 965.65 / 476.78 | 97.65 / 107.63 / 130.81 |

原生停用测量包含 UI、真实 Cordis 清理、原生状态确认及旧 IPC 清理错误检查；并非单独的内部销毁时延。第 2、3 次实际程序重开均读到两个独立保存开关为 true。测试未通过人为修改生产配置来“模拟”启停。

## 同一编译产物的原生附加验收

本轮在私有测试二进制上直接执行，不重编 Cargo：

| 测试入口 | 结果 |
|---|---:|
| `zero_plugin_host` 实际 headless Host / IPC 集成（使用本次默认编译特性；不冒称无特性编译） | 7/7 |
| `filelane_lib core::kernel::lifecycle_tests` 真实 Fiber 同 ID 停启、取消与关停屏障 | 3/3 |
| `filelane_lib core::transfer::tests` 原生临时路径复制、重命名、冲突及删除边界 | 7/7 |

真实安装扩展有独立旧版/新版 ZIP、Worker 模式和故障验收，结合该模块自己的交付记录检查；本页 GUI 未装任何真实扩展，不能把「空宿主」启停的数据用作真实 3D/大文件扩展启停耗时。

## 边界与后续

- 尚未建立正式 release 冷／暖启动 A/B、生产真实资产库长时间内存/CPU 或实机可见窗口视觉验收。独立非输入 desktop 的调度、WebView2 debug CDP 与正常工作桌面可能不同。
- 真实应用文件测试具体覆盖 F2、文件自动刷新及临时项目打开。没有在本轮真实 GUI 操作系统剪贴板、Windows Explorer 跨进程 OLE 拖拽、跨权限窗口、真实用户归档、外部软件或批量生产。
- 架构协议和前端资源开发验收另见 [插件生命周期资源计数](plugin-lifecycle-acceptance.md)，这些模拟 IPC 的局部时序不得与本报告的真实 WebView2 测量混算。
- 对不确定的长期优化先保留基线及测试脚本，不新增评分指标、通用调度后台或假想迁移设施。
