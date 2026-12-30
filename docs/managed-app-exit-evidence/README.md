# 外部应用退出与开发模式进程隔离验收

## 用户界面和行为

打开设置 → 应用与更新 → 应用与工具管理 → 应用目录。若当前界面将应用管理改为独立窗口，则点“打开应用与工具管理”；测试支持两种入口。普通应用（如 Argus、Zed）显示“独立软件 · 独立启动，关闭 FileLane 不影响”，没有联动退出开关。TraceDraw 属于协作工具，默认关闭“随 FileLane 退出”；开启后仅可对本次明确关联、且拥有真实可验证进程句柄的工具窗口请求正常关闭。关闭后保持独立运行。系统/内部组件（如 zpaqfranz、WinFsp）沿用内部生命周期，不混入应用退出控制。QuickLook 系统预览、安装器、内部 MCP 服务的入口没有关联外部关闭注册。

普通应用和默认不联动的协作应用从 Windows Shell 独立启动，不是开发服务器、Cargo 或 FileLane 的普通子进程。显式开启协作退出时，使用经过验证的独立创建路径并取得真实新进程句柄；不能安全完成时明确报错，不自动回退到可能被开发 Job 杀掉的普通 child 启动。退出时仍只发异步 `WM_CLOSE`，不强制终止，也不覆盖应用自己的未保存确认。

运行中关闭已建立的协作关联，退出时按当前设置决定是否发关闭请求。默认未联动启动的已有实例没有可靠持有句柄，之后打开开关不会通过应用名/PID补认这个实例；后续明确新启动的协作窗口才可能关联。强制结束 FileLane 时不会执行正常退出回调，不应把该行为当成协作关闭。

## 实际 Windows 验收范围

本次是**隔离合成场景**，不是实际用户正在运行的 FileLane 开发进程树，也不操作任何真实软件、项目或用户设置。

### 独立应用开发进程树/Job（真实生产启动助手）

[逐项结果](independent-job-results.json) 来自 Windows 原生 Job，而非模拟进程：

1. 创建仅包含本测试的私有 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job，模拟开发父进程 → FileLane → 旧普通 direct spawn 三个子链进程。通过实际项目的 `independent_launch.rs`、`collaborative_launch.rs` 启动三个无窗口合成应用：普通应用、协作默认 off、协作 opt-in。
2. 逐个读取可靠的进程句柄，检查执行文件身份、Windows Job 成员资格和实际父 PID：旧的 direct spawn 在 dev Job 和父链内，三个新启动应用均在 dev Job 外、父 PID 均非合成父链。协作 opt-in API 返回的真实句柄所标识 PID 与新合成实例一致。
3. 关闭只含测试进程的私有 Job：旧开发父进程和附属 FileLane、旧直接启动进程全部结束；三种独立应用全部未结束，并继续产生心跳（1→3、1→2、1→2）。最后仅写入测试目录 STOP 标记，三个新进程自行退出。没有向其它进程发送终止命令。

### 正常退出时的窗口关闭安全

真实 Windows [私有桌面合成窗口验收](native-private-window.txt) 在从不切换到的 private Desktop 内创建窗口；无真实软件或可见桌面操作。使用实际 `EnumWindows`、窗口所属 PID 校验和异步 `WM_CLOSE` 匹配：
- 启用且有真实持有句柄的合成窗口收到正常关闭消息。
- 未启用/开关在启动后关闭、隐藏窗口、外部同名未登记进程及已经退出的单实例转发 launcher 不受影响。
- 模拟未保存拒绝窗口和无响应的窗口保持运行；生产调用不等待它们，不强制结束。待测子进程自行超时退出，避免留下后台样本。
- [策略 Rust 定向测试](native-policy.txt) 覆盖默认值、协作开关持久化、与其它配置共同保存、普通软件历史误设被忽略、内部/安装维护入口拒绝。

### 真实设置面板（合成目录）

用 headless Chromium 显示实际 FileLane 前端，后端由测试编译的 Rust 桥调用真实配置写入/读取实现；装机状态只是合成示例，配置文件位于全新 TEMP 目录，不查真实用户安装目录。最终证据是在并行更新后的独立应用管理窗口中取得；基线直接嵌入设置的相同策略控件此前亦通过。若有前景设置模态框盖住独立窗口，测试在打开后关闭设置框再继续。只允许 `status` 和 `setCloseOnExit` IPC，不执行实际启动/安装/下载/升级。

- [TraceDraw 默认关闭](01-default-off.png)、[开启保存状态](02-opt-in.png)、[协作开关卡片](02-opt-in-card.png)。
- [重新打开保持选项](03-after-reopen.png)、[模拟写入失败明确提示](04-write-failure.png)。
- [普通软件独立](05-ordinary-independent.png)及[独立软件卡片](05-ordinary-card.png)、[内部工具](06-internal-excluded.png)及[内部工具卡片](06-internal-card.png)。卡片特写均为真实 Chromium 元素截屏，不是模拟图。
- [设置和原生逐项结果](settings-results.json)：最终六项 UI/配置检查、四项 Rust 策略测试和一项私有桌面实际关闭全部通过。含保存期间真实 DOM 禁用与文案捕捉、失败不假装已保存、不可适用 appId 被拒绝、局部修改没有覆盖其它旧配置。

## 如何独立复跑

在 FileLane 根目录。使用当前项目 Rust 工具链和已有 Node/Python Playwright/Pillow/Chromium 依赖；无需全量测试，也无需重新下载安装应用。

先获得当前代码对应的 Rust 库测试 exe（如已有同版本 exe，可直接使用，从而跳过编译）：

```powershell
$artifacts = cargo test --manifest-path 'src-tauri/Cargo.toml' --offline --lib --no-run --message-format=json
if ($LASTEXITCODE) { throw '定向编译失败' }
$exe = $artifacts | ForEach-Object { $_ | ConvertFrom-Json } |
  Where-Object { $_.reason -eq 'compiler-artifact' -and $_.profile.test -and $_.executable -and $_.target.name -eq 'filelane_lib' } |
  Select-Object -Last 1 -ExpandProperty executable
python scripts/test-managed-app-exit-policy.py --bridge-exe $exe --native
python scripts/test-managed-app-independent-launch.py
```

若 Python 默认 Chromium 路径不可用，可给第一条 Python 命令添加 `--chromium "已安装的 chrome-headless-shell.exe 路径"`。可省略 `--native` 单独执行设置面板/配置验收。该参数只允许两个明确的合成测试入口，不会执行其它忽略的原生测试。第二条 Python 命令通过小型无窗口 Rust 测试程序 include 当前的实际生产启动助手源码，读取当前 Cargo 已构建的 windows 0.62.2/windows-sys/tracing rlib，独立链接到临时目录、不竞争工程 Cargo build 锁；若本机有多个库版本，可指定 `--windows-rlib <与当前工具链匹配的libwindows-*.rlib>`。要实际验证独立 Shell 启动，需要本机可访问的 Windows Explorer 桌面会话。

**边界：** 合成私有 Job 与私有桌面的原生验收不能代替每个真实软件/管理员模式/异常桌面会话的实际试用；未关闭用户真实 FileLane 或任何已打开的用户应用，也未启动有可见界面的工具。没有访问真实配置、修改 UAC/执行系统权限变更。
