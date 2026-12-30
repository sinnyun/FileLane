# TraceDraw 工作室：无头验收

本目录保存工作室的可重复验收。只打开独立的无头 Chromium，不操作桌面，也不启动 TraceDraw 窗口。每次运行创建一个新的临时项目、公共档案和合成 PNG，绝不选择真实文件。正常工作区的 Vite 进程不参与测试。

## 如何复跑（Windows PowerShell）

在 FileLane 根目录运行。需要已有项目依赖、Node.js、Python（Playwright、Pillow 和 Playwright 的 Chromium）、Rust 编译环境及 FileLane 可以找到的 TraceDraw。请使用已有的安装，不需要拉取上游或构建发布包。

```powershell
$manifest = 'src-tauri/Cargo.toml'
$artifacts = cargo test --manifest-path $manifest --offline --lib --no-run --message-format=json
if ($LASTEXITCODE) { throw '定向编译失败' }
$exe = $artifacts | ForEach-Object { $_ | ConvertFrom-Json } |
  Where-Object { $_.reason -eq 'compiler-artifact' -and $_.profile.test -and $_.executable -and $_.target.name -eq 'filelane_lib' } |
  Select-Object -Last 1 -ExpandProperty executable
if (-not $exe) { throw '未找到 FileLane 库测试程序' }
python scripts/test-tracedraw-studio-visual.py --bridge-exe $exe
```

如果本机安装的 Playwright Chromium 与 Python 默认查找的版本不同，可以指定已安装的 `--chromium "…\chrome-headless-shell.exe"`。验收脚本不下载软件。只运行工作室流程及一个 PSD 写盘回归，不执行项目全量测试。成功退出码为 0；输出末行是该次临时目录的 `results.json`。失败时保留出错步骤、截图及 Vite 日志。

## 覆盖和边界

- 1440、960、760 像素宽的布局、窄屏下重新排列、列表选择与属性同步、默认 CDR、PSD 尺寸/分辨率、点击布局图中的图片聚焦对应字段。
- 图文版式的示意和后台 TraceDraw 实际出图分别验证。PNG 不只检查返回字符串，还检查尺寸、像素色差和合成图片自身的颜色。真实预览不会增加项目文件或计划物料；编辑后旧预览失效。失败可重试。
- 用公共档案收录临时图片，将建项生成的 `.tdraw` 存为母版，再粘贴两件物料。逐件生成、母版完整性、单页拼版、生成成功才登记计划以及重开项目后的去重计划均有断言。
- 浏览器里的目录/文件选择器、项目存储与本地图片 URL 由隔离适配代替。公共档案的加载、保存、复制与扫描，以及 TraceDraw 的生成和 PNG 渲染，调用项目实际 Rust 路径与本机 `--mcp` 后台进程，不是模拟结果。重开验证的是同一个浏览器会话刷新后的工作区恢复，不代替安装版重启测试。
- 未启动 CorelDRAW/Photoshop、未测试 Windows 原生文件选择窗或 `--mcp-window`。PSD 的实际临时文件创建和重名保护另以生产写盘函数的离线测试验证；CDR 确认的是原有设置入口，不等于真机 CDR 生成。
- 桌面图、窄屏图和拼版截图只含合成素材。截图中当前项目路径已遮挡，遮挡不改变布局测量。

## 本轮结果

2026-12-31：19 项断言通过。验收实截图曾发现 100% 预览只显示竖版画稿的上半张；修复并重跑后，1440 像素窗口中纸张高约 382 px（可用 465 px），760 像素窗口中高约 173 px（可用 211 px），两种尺寸都能看到整页。另验证缩小、放大和复位。开发服务在调整窗口时有两条 ResizeObserver 通知延后提示；尺寸断言、后续交互和页面异常监测均通过。
 
见 [逐项结果](results.json)、[桌面实际预览](selected-real-1440.png)、[窄屏实际预览](selected-real-760.png)、[两行拼版](studio-grid.png)。[单图 PNG](single-proof.png) 和 [拼版 PNG](grid-proof.png) 是实际 TraceDraw 导出，不是界面截图。



