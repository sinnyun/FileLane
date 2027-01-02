# 工作区联动与文件边界专项验收

日期：2027-01-02。Windows 本机，FileLane 0.1.17，基线 `b63e620` 及其后工作区统一任务/管理入口的当前工作树。验收不访问用户项目、正式素材库、生产归档或物理桌面；在新建的私有 Vite 服务和独立 headless Chromium 上操作真实 FileLane React 界面、Cordis 组件与 CSS，native bridge 被测试替代，无真实磁盘命令、系统剪贴板、后台 Worker 执行或归档检出。

## 工作区端到端

`scripts/test-workspace-integration-browser.py` 复用原扩展模式模拟 bridge 和隔离浏览器 runner。13 项真实浏览器交互检查已通过：

| 路径 | 断言 |
| --- | --- |
| 浏览单选 | 文件工具面板、右键菜单同时出现同一文本文档/校验工具；两次调用的实际 IPC 载荷都是 alpha.txt |
| 浏览多选 | 同扩展名两个文件完整交给复制命令，不截取部分选区；混选不同格式时只显示全部文件适用的扩展 |
| 浏览 → 扩展任务 | 多选加入规则草稿，未保存时配置调用数不变；显式保存后规则暂停，不自动执行 |
| 浏览 → 项目库 | 切换后右键浮层和文件工具对话框消失 |
| 项目库 | 使用本地在线文件替换草稿；离线归档文件拒绝，原已保存规则不变且不执行检出 |
| 项目 → 画布 | 真实文件节点对应同一路径，面板与菜单工具集合一致 |
| 画布 → 扩展任务 | 选中节点加入规则草稿，撤销后恢复跨工作区共用的已保存规则 |
| 画布 → 运行记录 | 浏览和画布触发的三个工具执行出现在同一任务服务的记录中 |
| 工具取消 | mock 宿主先接收取消请求，仍未报告停止；任务继续显示运行中，只有最终成功回报后才标记完成。测试以确定性的 promise 放行控制完成时刻，而非依赖计时 |
| 资产库 | 在线资产可作规则输入，含离线资产的完整多选拒绝并保留草稿；全流程只有一次主动保存、没有自动后台执行 |
| 返回浏览 | 原文件卡仍可用，重新展示工具，不自动重跑或重复注册 |
| 安全边界 | 不产生真实剪贴板、磁盘写命令或原件修改 |

另两套既有 headless Chromium 回归脚本已在本轮修改前的提交基线上通过：`test-library-markup-isolated.py` 7/7（项目库图像解码及缺失占位、排序/分组/搜索、归档状态/可达按钮、跨工作区的全局搜索）；`test-project-markup-browser.py --browser-only` 7/7（保存关系、顶部控件、弹出菜单不使网格跳变、关系线和相机、960×640 可用性、从项目状态栏切到浏览实际目录）。两者的 native 行为依然是模拟，不单凭此声称 Windows OLE 交互已验证。

## 文件与缓存定向回归

`Vitest` 在当前分支初始基线的七个定向测试文件 **34/34**。覆盖同路径/相同时间和尺寸替换、只按受影响根目录清缓存（同前缀无关目录保持）、扩展缩略图提供方切换、切页后的旧 URL 失效、挂载前撤销缩略请求、160 个可见文件加重复项合为 128+32 两次请求、画布与浏览刷新、共享文件工具完整选区。

缓存实际本地合成夹具：32 个 Windows 临时目录，每目录 4 个测试文件。首次通过真实 Node fs readdir/stat 读取 32 个目录，重复读取相同样本时读取 **0 个目录**。本轮与其他定向测试合跑时第一次 P50=0.6754 ms/P95=3.9145 ms，第二次 P50=0.0047 ms/P95=0.0077 ms。仅测共享目录代表文件发现及内存结果复用，不含原生 IPC/NTFS 监控延迟、图片解码、GPU 或整程序性能；耗时随运行环境波动，目录次数才是稳定断言。不增加第二套缓存。

本机真实 Windows 原件保护、Rust 持久化、取消、进程和生产程序启动由单独 native gate 验证。不能由以上模拟 IPC 推断实际归档检出、外部 Explorer OLE 拖放、真实系统剪贴板、磁盘满/断电或第三方同步软件写入。这些不作为当前通过项。

## 复跑

在项目根目录（已安装依赖及可用 Chrome/Playwright）执行：

```powershell
python -B scripts/test-workspace-integration-browser.py
python -B scripts/test-library-markup-isolated.py
python -B scripts/test-project-markup-browser.py --browser-only
bun x vitest run src/core/__tests__/folder-thumb-cold-warm.test.ts src/core/__tests__/folder-thumb.test.tsx src/core/__tests__/file-browser-thumb.test.tsx src/core/__tests__/browser-live-refresh.test.tsx src/plugins/__tests__/folder-live-refresh.test.tsx src/plugins/__tests__/incremental-canvas-refresh.test.ts src/core/__tests__/file-tools.test.tsx --silent=false
```

脚本输出 `EVIDENCE` 临时证据目录与逐项 PASS；浏览器 rerun 不接入用户数据。图像及 JSON 证据保存在本目录的 `workspace-integration-evidence/`。

### 主要截图（均为私有 Headless Chrome 合成样本）

- [浏览文件工具](workspace-integration-evidence/01-browser-tools.png) / [浏览混选](workspace-integration-evidence/02-browser-mixed-menu.png) / [多选后台规则草稿](workspace-integration-evidence/02-browser-background.png)
- [项目库离线拒绝](workspace-integration-evidence/03-library-reject-offline.png) / [画布文件工具](workspace-integration-evidence/03-canvas-tools.png)
- [取消确认等待](workspace-integration-evidence/04-cancel-ack-pending.png) / [返回浏览](workspace-integration-evidence/05-return-browser.png) / [资产库混选保护](workspace-integration-evidence/06-asset-reject-mixed.png)
