# FileLane 画布性能测试：以后怎么跑

这是一套 **真实 Windows Tauri/WebView2 主画布** 的可重复验收工具，不是网页模拟分数，也不使用用户已有的项目。已有真实测量原始记录、历史 CSV、截图和可再生成的合成测试数据均保存在项目中。

## 1. 最常用的一键命令

在 PowerShell 进入项目根目录：

~~~powershell
Set-Location -LiteralPath 'F:\AI\geren\FileLane'
.\scripts\run-canvas-performance.ps1 -Profile Quick
~~~

此命令默认使用目前已有的 **冻结历史测试包 production2**，只跑 1k/5k 标准适配与真正全部可见的紧凑 10k。它不构建、不更新依赖、不启动实际工作项目，不做全量单元测试。

**修改代码之后，务必换一个新的名字构建，再测试刚修改的版本：**

~~~powershell
.\scripts\run-canvas-performance.ps1 -Profile Quick -Variant perf-next-01 -Build
~~~

下次开发改动继续使用新 Variant，例如 perf-next-02。脚本拒绝覆盖已有同名测试 exe，尤其不能把新代码构建成 production2 或 round13，误将新结果当成旧基线。现有测试包可以反复使用，而每次测试结果都会写到独立的新目录。

需要确认完整的标准矩阵时，继续用刚构建的同一个独立包：

~~~powershell
.\scripts\run-canvas-performance.ps1 -Profile Standard -Variant perf-next-01
~~~

| 档位 | 实际测试 | 使用时机 |
|---|---|---|
| Smoke | 标准 1k 适配，1 组 | 验证程序能打开、测试链路和自动保存正常 |
| Quick（默认） | 标准 1k、5k 适配 + 紧凑全 10k，3 组 | 日常画布性能修改后 |
| Standard | 标准 100/1k/5k/10k 适配及 100% 编辑 + 紧凑全 10k + 混合 1k/5k + 集中混合全 10k，12 组 | 阶段完成、较大画布改动后 |
| Full | Standard + 5k 混合独立重复3次 + 全 10k 交错混合 + 1k 密集连线 + 1k 复杂结构守卫，18 组 | 专项渲染架构变更或有明确完整对比需求 |

Full 仍只是**画布性能专项**，不会跑整套项目的前后端测试。日常不要随意用 Full；某一功能改动可以直接选一个场景（见第 4 节）。

只列出计划、不启动任何程序：

~~~powershell
.\scripts\run-canvas-performance.ps1 -Profile Quick -PlanOnly
~~~

只生成合成数据、计算指纹，不启动程序，也不需要存在测试 exe：

~~~powershell
.\scripts\run-canvas-performance.ps1 -Profile Quick -Variant fixture-check -FixtureOnly
~~~

## 2. 环境、构建与安全边界

已验证的本机工具链：Windows + WebView2，Python 3.12.6、Playwright 1.49.1、psutil 6.1.1、Bun 1.3.9，Rust 1.100.0。Python 建议 3.12（脚本至少要求支持 hashlib.file_digest 的 3.11）。已有依赖无需重装；若新机器缺 Python 包，在项目目录执行：

~~~powershell
python -m pip install -r scripts/requirements-canvas-performance.txt
~~~

测试通过已有的系统 WebView2 应用连接本机 CDP，而不是启动 Playwright 自带 Chromium，所以本测试不要求下载 Playwright 的浏览器。构建需要项目现有的 Bun/Cargo/Tauri 依赖及工具链；快捷入口的 -Build 默认使用离线 Cargo，不拉取上游、不修改安装依赖。有锁文件但还未安装依赖的新环境，需要先按项目原本依赖安装方式准备，不能为一次性能测试升级依赖。

仅手动构建独立测试包也可以：

~~~powershell
.\scripts\build-canvas-p6.ps1 -Variant perf-next-01
~~~

注意：直接调用旧的构建脚本允许用同名 Variant 覆盖旧产物；建议通过上面带 -Build 的快捷入口强制使用新名字。构建生成的程序路径为：

    src-tauri/target/debug/filelane-p6-<variant>.exe

不同测试包采用独立应用标识、临时应用目录和 WebView2 profile。测试程序只打开脚本在系统 TEMP 中生成的随机合成项目，使用本机随机 CDP 端口；测试结束只结束自己启动的测试进程。不要改为正常的 FileLane.exe 或用户实际项目。快捷入口的本地独占 lock 防止它自身重复并行运行；不要同时使用旧测试命令、开发构建、重量级程序或多份性能代理。

- 已打开正常 FileLane 的情况下，快捷构建会提示用户自行保存关闭，不会强杀程序。不要用正常 start-dev.bat 为测试启动，它原有路径会清理同名程序和端口进程。
- 如需看实际开发态界面，用安全独立入口：**scripts/start-dev-isolated.ps1**。它不会杀已有进程，也不导入用户项目。自动开发态 smoke 见第 5 节。
- 正常默认启用混合渲染。需要同一份源码的纯原生对照时，单独构建一个新包：

~~~powershell
.\scripts\run-canvas-performance.ps1 -Profile Quick -Variant perf-next-native -Build -NativeOnly
~~~

- NativeOnly 是构建环境 FILELANE_HYBRID=0；它不是已构建 exe 的运行参数。已建好的原生测试包直接用 -Variant 选择。运行程序内也可在「设置 → 项目画布 → 大画布混合渲染加速」关闭并重新打开，该方式是运行时回退，不等同于编译时完全绕开混合渲染集成。
- 快捷入口默认记录 V5 非阻塞观察器，不使用历史旧文件锁观察模式。历史的 FILELANE_P6_LEGACY_READER=1 只作专门故障对照，不能与默认测量混算。

## 3. 结果存在哪里

每次快捷测试产生项目内独立的时间目录，例如：

    performance-results/20261228-154530-production2-smoke-4276182b/
      run-manifest.json
      01-standard-1000-fit.jsonl
      summary.csv
      screenshots/<run>/1000-fit.png

- run-manifest.json：档位、每个场景和步骤、开始/结束时间、依赖版本、测试 exe 完整 SHA256、Git HEAD/分支/dirty 状态、状态和 tracked diff 输出指纹。现有历史 exe 的源码归属不能仅凭当前 Git 状态认定；用 -Build 才表示本次从当前源码构建。指纹不含未跟踪文件内容，也不等同于完整源码快照。
- 一个场景一个 JSONL 文件，逐次实际读数完整保留。即使后面的步骤失败，前面的文件、错误状态和截图不会丢失。
- summary.csv：一行一个样本，方便比较帧率、首移、最长帧、真实位移间隔和保存。
- screenshots：实际测试窗口截图；加 -NoScreenshots 可省略。
- 临时合成项目、WebView2 用户目录及 exe 不复制进结果目录。结果目录本身在项目内长期保留，默认通过局部 .gitignore 避免未经选择的每次本机跑分进入版本控制。重要里程碑可另外审核并人工归档到 docs/canvas-p6-evidence/。

已经归档的历史结果（不覆盖）：

- [最终默认合并验收与完整说明](CANVAS_P6_HYBRID_INTEGRATION.md)
- [最终 production2 CSV](CANVAS_P6_HYBRID_PRODUCTION_FINAL.csv)、[初始默认包完整矩阵 CSV](CANVAS_P6_HYBRID_PRODUCTION_INITIAL.csv)
- [Round13 原生基线 CSV](CANVAS_P6_ROUND13.csv)、[基础原生性能历史](CANVAS_P6.md)
- [原始 JSONL / JSON 证据及校验清单](canvas-p6-evidence/raw/README.md)、[截图索引](canvas-p6-evidence/screenshot-index.csv)

production2 是冻结的默认合并参考包，SHA256 **85C3CE3C9B8B44FEEA44E4B6DB6DBE1B0342E2A1C7F9616C00037ACFB34BEF01**。原生 Round13 历史基线 SHA256 **5C9F361736A0A4F647F6051A55BB29B71B9C12ED1D796BF25CFC63B708815918**。二进制不放进 Git 文档；如果未来本机删除了历史 exe，保留的 JSONL/CSV 可以读，但不可声称用新代码复现旧二进制。需要严格旧版对照时，使用已确认同一 SHA 的本机旧测试包，或在相应历史源码状态重新构建并记录新的 SHA。

本次新增快捷脚本的实际 smoke 已验证：production2 标准 1k **59.94 FPS**，1 真原生+999 静态、1000 个小地图对象、真实位移、拖中磁盘静默、松手正确保存，0 功能失败/0 帧率目标未达。无启动合成生成测试中，1k/5k/紧凑10k 数据指纹已保存，可复查 [新包装器 smoke 原始结果](canvas-p6-evidence/raw/packaging-smoke-production2.jsonl)。

## 4. 测试数据与指定单项

测试不保存巨大个性化项目副本；生成器在 scripts/canvas-p6-benchmark.py 与 scripts/canvas-p6-hybrid-acceptance.py。模型节点 ID、位置、尺寸、边和合成文件都固定，随机 run ID 只用于隔离目录。最新生成器对原始合成模型与合成素材内容生成 fixture_sha256（去掉本机路径），以后对比必须匹配该值或确认同一历史数据几何。旧记录在添加指纹之前生成，不能伪造旧文件中没有的字段。

| scenario | 数据含义 |
|---|---|
| standard | 200×120 普通便签、250×160 间隔，网格；标准 5k/10k 的 Fit 受5%最小缩放影响，未必全部可见 |
| compact | 历史100×100紧凑10k，124×88，间隔140×106，5%时真实全10k同时入屏 |
| compact96 | 高度96的不同实验数据，和 compact 不可直接混算 |
| mixed-empty | 固定24个实际合成 PNG/TXT/空文件夹引用，其余普通便签 |
| mixed-cluster | 紧凑网格中同样24个原生资产集中边侧；已验证全10k入屏 |
| mixed-interleaved | 紧凑网格中24个真实资产按分散顺序插入；复杂重叠时安全回退完整原生，可能低于目标 |
| mixed | 合成文件夹含真实 child.txt，但不等于已创建画布子节点 |
| dense | 每格横/竖邻接的真实关系，1k 数据为1936边，观察连线回退成本 |
| guard / mixed-overlap | 锁定、旋转、嵌套守卫，或真实文件与上层普通卡的 z 重叠 |
| overlap-notes / dense-mixed | 补充边界：纯便签重叠、混合文件和关系图 |

直接测试指定场景，避免跑其他档位。例如只测混合 5k 三次：

~~~powershell
$run = Join-Path 'performance-results' ("manual-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
python scripts/canvas-p6-hybrid-acceptance.py --variant production2 --sizes 5000 --modes fit --scenario mixed-empty --repeat 3 --duration 1.5 --output (Join-Path $run 'mixed-5000.jsonl') --screenshot --evidence-dir (Join-Path $run 'screenshots')
~~~

同口径紧凑全 10k 原生基线：

~~~powershell
python scripts/canvas-p6-hybrid-acceptance.py --variant round13 --sizes 10000 --modes fit --scenario compact --output (Join-Path $run 'round13-compact.jsonl') --screenshot --evidence-dir (Join-Path $run 'screenshots')
~~~

如旧 round13 不存在，程序会明确报错而不是改用新版本。不要用相同 --output 参数覆盖测试历史；现有 Python CLI 如果输出文件已存在是追加模式，要每次用独立目录。快捷入口自动处理独立目录。

## 5. 还可单独复验哪些真实操作

以下只针对实际改动，默认不随性能矩阵执行。所有脚本使用项目自身位置定位，并只打开独立测试包；以下直接命令从根目录运行即可。

~~~powershell
# 首次鼠标命中、拖动、触屏/笔协议模拟（实际可信 CDP 输入）
python scripts/canvas-p6-hybrid-acceptance.py --variant production2 --scenario standard --sizes 1000 --cold-action pen --output (Join-Path $run 'cold-pen.jsonl')
# 冷笔拖动，兼容鼠标事件、真实坐标和落盘对照
python scripts/p6-tests/pen-drag.py production2
# 实际设置页关/开、重开保持偏好
python scripts/p6-tests/settings-toggle.py production2
# 三次重开同项目/适配，实际文件夹点击，检查相机矩阵
python scripts/p6-tests/fit-reopen.py production2
# 实际文件菜单、图片 Lightbox、真实文件节点拖动与原文件哈希
python scripts/p6-tests/mixed-file-actions.py production2
# 实际项目切换/框选/删除/撤销/低倍接线/缩放/取消拖动
python scripts/p6-tests/graph-actions.py production2
# 只有排查 Canvas 2D 不可用保护时：人工故障注入，非真实硬件故障
python scripts/p6-tests/context-failure.py production2
# 开发态实际入口及 Vite 模块、隔离窗口、1k 拖动；可能触发 Cargo 修改构建
python scripts/p6-tests/dev-smoke.py
~~~

这些脚本输出实际 JSON、截图及临时 EVIDENCE 路径；可将必要的结果文件/截图挑选归档到项目，不要复制其整个临时目录或 profile。graph-actions 会验证实际 UI 交互路径；若工具或布局改变导致命中失败，保留错误、重新检查实际界面，不要绕过真实事件。

冷首击还可选 --cold-action click|drag|right|double|tab|touch|pen|keyboard-move。CDP 输入是浏览器真实受信任协议，不等于物理手写笔/压力硬件，也不是 Windows 跨程序文件拖出。纯几何研究脚本 scripts/canvas-p6-spatial-probe.mjs 只能说明空间命中算法，不可以作为 UI 的 FPS。

## 6. 看什么才算性能通过

先看 **功能正确**，而不是单纯 rAF 数字：

1. valid_move 为 true，有多次 actual_moving_frames，实际屏幕节点位移，松手后的坐标真实落盘：persistence_passed 为 true。
2. workspace_quiet_before_drag 与 workspace_quiet_after_release 真实静默，workspace_files_unchanged_while_held 为 true。默认观察的是 v1/v2 文件的时间戳、大小及回读，不能凭无法包装的 Tauri invoke 宣称 IPC 调用数为0。
3. coverage.model_nodes / minimap_nodes 保留全图；分清 native_nodes、hybrid_static_count、model_fully_inside 与 intersecting_model_nodes。只有真实完整入屏时可称全 10k 同时可见。标准图适配只显示部分是正常的，不得把删模型或减少地图当作优化。
4. FPS 是持续按住期间浏览器 rAF 采样速率；还要看 first_move_ms（从实际按下至首个真实位置变化）、frame_max_ms、frame_p95_ms、moving_interval_mean/max_ms 与 pointer_held_ms。平均60FPS不代表起步无卡顿。极端 rAF 时间戳可能跨按下边界，原始值照录，不随意截掉。
5. 100/1k 目标接近60FPS（60Hz设备实测59.94通常已接近刷新率，快捷摘要按≥59判断），5k≥45，10k≥30。Guard、dense、复杂交错回退不保证达到阈值；功能回退安全和性能达标是两个不同结论。快捷入口只在功能门失败时结束为失败，FPS未达单独记录 target_misses，不装作通过。
6. 同一个场景、同样大小/几何、视口、缩放、屏幕DPI/刷新率、真实输入时长和采样协议比对候选与基线。优先同机器、同负载、同顺序；不要混合生产、开发 HMR、故障注入、CPU trace 或几何探针的帧率。发现异常重复2–3次，同时保留首次和所有后续样本，不用最好值替代失败。

冻结终版的实际代表值：

| 场景 | FPS | 说明 |
|---|---:|---|
| 1k 标准 Fit | 59.94 | 实际完整1000 |
| 5k 标准 Fit | 59.95 | 实际4295可见 |
| 紧凑全10k | 55.79 | 10000完整入屏 |
| 5k 混合 | 43.14 / 51.77 / 51.38 | 三次都保存，只有2/3达45 |
| 集中混合全10k | 55.41 | 10000完整入屏 |
| 复杂交错全10k | 25.12 | 全原生安全回退，未达30 |

密集关系1k历史真实原生回退约19.71FPS；没有把所有复杂图都称为实时60FPS。真实硬件笔压感、系统级跨程序原文件拖出及全部辅助访问仍不在已验证覆盖内。

## 7. 以后 AI 做性能回归先读此文档

- 第一步确认改动是画布哪个模块，再选择 Smoke/Quick 或单一指定场景；不默认全量测试。
- 修改代码之后先构建一个唯一的新 Variant；确认 exe SHA 与 Git 状态，不把旧包测试当作新代码验收。
- 基准和新包使用同样数据与渲染状态，由真实窗口完成指针交互和文件回读。发现低于目标保留原始数据、独立重复并检查长帧；确有需要再单独诊断。不能通过隐藏原有功能或删除图数据得到分数。
- 运行前确认没有其他性能代理、构建或重负载工具同时执行。一个原生/构建门禁；不启动/结束用户当前窗口。
- 每阶段更新独立结果目录和必要文档。清楚区分已通过、未达标、未验证、诊断，以及开发态和生产态；只归档合成证据，不保存用户数据或测试二进制。
