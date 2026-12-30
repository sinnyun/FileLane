# 缩略图性能回归：私有 Windows 原生复测

问题：0.1.7 升级后，即使文件没有变化、旧缩略图已经存在，也出现可见卡片逐张加载和明显的 CPU 消耗。不要为排查这个问题删除正常的 FileLane 缓存。

## 结果（2026-12-30，Windows / 静态 Tauri + WebView2）

同一台机器、同一组 192 张 2048×1536 的合成 JPEG。同一轮先运行一个版本，退出后才运行另一个；第二轮颠倒顺序。两版读取一模一样的源文件和预先生成的有效旧格式 LOD1 PNG。v0.1.7 为 `18bcc34`；两份私有静态二进制 SHA 和图片集合摘要均在 [results.json](results.json)。没有并发编译、真机用户素材、用户缓存或正式安装包写入。测试没有清理系统文件缓存，因此“冷”指 FileLane 尚无缩略图，不是物理磁盘冷启动。

| 指标 | 第一轮：0.1.7 → 修复版 | 第二轮：0.1.7 → 修复版（先跑修复版） |
|---|---:|---:|
| 192 张旧缓存中被重写的数量（字节或末次写入时间变化） | 192 → 0 | 192 → 0 |
| 后端旧缓存批次 P95 就绪通知 | 638 → 34 ms | 639 → 33 ms |
| 该批次原生进程 CPU 时间（多线程合计） | 2469 → 63 ms | 2375 → 47 ms |
| 空闲 2.5 秒，主进程单核占用率 | 99.6% → 0% | 100.2% → 0% |
| 双击文件夹后，首屏 55 张旧缩略图全部显示 | 333 → 162 ms | 339 → 189 ms |
| 滚到文件夹底部，49 张实际可见缩略图全部显示 | 266 → 100 ms | 280 → 89 ms |
| 离开再进入，首屏全部显示 | 117 → 75 ms | 92 → 77 ms |
| 真冷缓存的后端 P95（必须解码原图） | 598 → 612 ms | 633 → 620 ms |
| 真冷缓存的浏览首屏 | 第一轮未单独采样 | 328 → 311 ms |
| 同名文件同大小、还原修改时间：不按刷新，红图变蓝 | 均通过 | 均通过 |

第一轮旧缓存处理期间，进程逻辑读量从 148,652,325 降到 94,256 字节，写量从 21,653,040 降到 67,992 字节（包括 IPC 等，不是物理硬盘读写计数）。所有 192 个就绪回执均去重核验。只统计 FileLane 原生进程 CPU，不含 WebView2 子进程，100% 指一个逻辑核心而不是整台电脑。0% 指采样分辨率内未记录到 CPU 时间。前端测试另按实际绘制帧内图片元素解码完成计时；不是把后台通知时间当成用户看到图片的时间。**这个修复恢复已看过图片的速度；从未看过的图片仍要解码，两轮不能说明冷缓存吞吐有一致提升。**

## 下次怎样运行

Windows，在目标仓库根目录启动 PowerShell。需要可离线构建当前 FileLane 的工具链与依赖（Rust/MSVC、已安装且匹配锁文件的 Node/Bun 依赖），以及 Python 的 `Pillow`、`psutil`、`playwright`；只使用系统 WebView2，不另装 Chromium。建议把所有对照放在同一个临时目录，先完成两个构建，再跑基准，以免编译争抢 CPU。创建新目录的例子：

```powershell
$d = Join-Path $env:TEMP ("filelane-thumb-perf-" + [guid]::NewGuid().ToString("N").Substring(0,10))
.\scripts\build-thumbnail-perf-isolated.ps1 -RunDir $d -Label Old -Revision v0.1.7
.\scripts\build-thumbnail-perf-isolated.ps1 -RunDir $d -Label New -Revision HEAD

python scripts/test-thumbnail-perf-isolated.py --root $d --exe Old.exe --label Old1
python scripts/test-thumbnail-perf-isolated.py --root $d --exe New.exe --label New1
python scripts/test-thumbnail-perf-isolated.py --root $d --exe New.exe --label New2
python scripts/test-thumbnail-perf-isolated.py --root $d --exe Old.exe --label Old2
```

构建脚本只读取指定 **Git 提交**（调未提交的候选改动请先做阶段提交）；每次构建使用不同 Label。基准启动嵌入私有标识/路径的静态 FileLane，并再次向后端查询 configDir 与 cacheDir，确认它们均位于 `$d\app` 后才继续。普通安装版不可作为测试参数。四个进程都单独打开并关闭测试窗口，不会终止用户原有进程。首次离线编译可能花时间与磁盘，脚本不会自动安装依赖或清理已有目录。

- 数据：`$d\suite` 是合成样本；各阶段使用不同目录，以免旧缓存污染冷对照；同一阶段的基线和候选版本保持路径和字节一致。
- 输出：`$d\Old1.json` 等含进程读写/CPU、P50/P95/最后回执、首张/半屏/全屏时间、视口图片数、缓存写回数；`*-grid.png` 是这一轮在合成目录实际渲染的网格。失败不是成功，检查 JSON 的 `error` 及该轮 `*-ui.txt`。不要提交含本地用户名或路径的原始截图/界面文本。
- 回归判断：首先看 192/192 回执、有效旧文件 0 重写、闲置不持续占用一核、同名覆盖红→蓝且不刷新。另行比较两轮实际首屏和滚动时间，不能以“所有测试通过”替代速度对比。若要评价别的机器、同步盘、PSD/RAW 或特别大的图库，请另做对应的输入对照；以上数字不代表这些场景。
