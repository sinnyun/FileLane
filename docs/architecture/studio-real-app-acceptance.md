# 工作室实机验收：审阅 PDF / TraceDraw 模板扫描 / 批量生产 · 2027-01-02

此轮使用同一隔离的 Windows Tauri 原生程序与 WebView2 内容表面，通过真实 UI 正常点击和真实进程 IPC 执行，非浏览器 mock。只读取项目内合成母版、独立扩展 ZIP 与临时合成数据，不启动用户 TraceDraw、CDR 或其他外部程序，不读取生产档案。**最终 9/9 项通过；真实缺陷和早期测试脚本失败均保留在总验收历史。**

## 入口与可复跑方式

- 共享驱动：[test-business-real-app.py](../../scripts/test-business-real-app.py)，私有桌面、私有应用目录和 WebView2 profile、已构建的实际 FileLane 二进制。按照该脚本的 prepare/build/run 说明使用；不与生产客户端共用配置或数据。
- 工作室用例：[architecture-real-app-studio-cases.py](../../scripts/architecture-real-app-studio-cases.py)；主入口为 exercise，单独 PDF 复验为 rerun_pdf。依赖 Python Playwright、Pillow 和 PyMuPDF；独立扫描器 ZIP 来自相邻的 FileLane-Extensions 项目 dist。每次创建自己的新合成项目及资产库，先检查实际 host config/cache 和所有项目列表路径确实属于私有根。
- 合成母版源：[triangle-desk-card-A4.tdraw](../../scripts/fixtures/studio/triangle-desk-card-A4.tdraw)，第二母版由脚本复制并重命名数据字段。导入合成文件采用真实原生 Bridge 初始化隔离资产库，随后在 FileLane 的资产详情执行真实扫描和工作室 UI 调用；原生系统文件选择器未伪装为通过。
- 审阅输出与母版生产并非通过 fake IPC；每次生成后均独立解析磁盘结果。实际证据：[studio-results.json](business-real-app-evidence/studio/studio-results.json)。

## 九项实测通过

| 真实行为 | 结果 |
|---|---|
| 工作室 → 审阅合 PDF → 从导图目录载入 → 一键合成 A3 PDF | 6 个已载入页面；主动移走 1 张合成源后生成 v1/v2，均实际 5 页、2,131,567 字节，独立 PyMuPDF 解码全部页面。A3 横版 1190.55 × 841.89 pt，2次源 SHA 和首版字节不变，缺页与超0.5MiB目标提醒可见 |
| 外部程序隔离 | 确认真实 tracedraw:tools status 的 installed=false，安全禁止工具自动查找用户程序；不声称真实 MCP 校样通过 |
| M3 独立模板扫描器安装状态 | 真实已安装 io.filelane.extensions.tdraw-template-scan 1.0.0，协议5，active/enabled。此轮沿用此前通过原生 Bridge 安装的私有包，并逐项核对已解包成员与原 ZIP 字节 |
| 隔离资产库导入 | 两个 .tdraw 与一个自制 PNG Logo 的 3 个管理副本，原件 SHA 完全相同 |
| 真实资产详情 → 设为模板 / 扫描槽位 | 同一母版内置、明确选定的协议5输出完全相同，额外真实 IPC 确认未回退内置；两个模板各9个描述符，跨模板字段不同 |
| 非法模板扫描 | 仅故意损坏一个隔离管理副本后，真实扫描失败提醒可见，上一轮完整槽位和时间未被破坏，原母版未改写 |
| 模板恢复 | 立即还原管理副本字节，实际重新扫描成功，槽位和原结果一致 |
| 工作室动态模板切换、批量生产 | 实际两种模板字段隔离；无效路径式文件名禁用生成；在当前合成项目通过 UI 连续生成两个独立 .tdraw，均为 445 × 317mm 的一页两份桌卡，364 个唯一可编辑对象，所有姓名/公司/会议文本两面替换与4张 Logo 位的实际像素校验通过，复用单个名称对应的图像 blob；首次产物和全部源文件 SHA 不变 |
| 关闭合成项目 | 通过实际项目标签关闭，回到项目主页 |

## 实机发现及修复：审阅生成按钮被收集篮遮挡

第四轮真实鼠标点击的日志确认可见且启用的「一键合成 A3 PDF」却被全局固定 .fl-shelf-trigger 捕获鼠标，实际截图保留：[修复前](business-real-app-evidence/studio-pdf-fab-overlap-before.png)。这不是原生 PDF 编码失败，也不是单纯的脚本定位问题。

本轮只修改嵌入审阅的 footer 布局，按收集篮的固定底距(36px)和主题按钮高度预留垂直空间；主要按钮复用现有 fl-btn / fl-btn-primary。未改变收集篮或其他工作室模式功能。本轮不声称已验证所有窗口尺寸；实际验收尺寸为 **CSS viewport 1280 × 840，DPR 1.5**。普通鼠标点击前及第二次输出前测量：

| 真实几何 | 初次生成前 | 有警告的第二次生成前 |
|---|---:|---:|
| PDF 按钮 y 高度范围 | 712–740 | 691.708–719.708 |
| 收集篮按钮 y 高度范围 | 776–804 | 776–804 |
| 两个区域交叠 | 否 | 否 |
| elementFromPoint 命中主按钮中心 | 是 | 是 |

实际点击而不是 force click 或 JS 触发：两次生成合并 PDF 均成功，[修复后](business-real-app-evidence/studio/studio-00-pdf-shelf-clearance.png) / [v1警告](business-real-app-evidence/studio/studio-01-pdf-warnings.png) / [v2结果](business-real-app-evidence/studio/studio-02-pdf-v2.png)。相关 Vitest 2 文件3/3通过（studio-workspace 和 feature-review-deck），嵌入审阅主题/布局契约及原 IPC 请求与警告回归。

## 真实截图与不在本轮范围内的边界

1. [真实独立包启用](business-real-app-evidence/studio/studio-03-scanner-installed.png)
2. [桌卡槽位](business-real-app-evidence/studio/studio-04-scanner-real-fields.png)
3. [库存标签槽位](business-real-app-evidence/studio/studio-05-scanner-second-template.png)
4. [错误提醒及槽位保留](business-real-app-evidence/studio/studio-06-malformed-scan-retains.png)
5. [不同模板动态字段](business-real-app-evidence/studio/studio-07-dynamic-inventory-fields.png)
6. [共用/逐行桌卡字段](business-real-app-evidence/studio/studio-08-dynamic-desk-card.png)
7. [真实单页双人拼版完成](business-real-app-evidence/studio/studio-09-batch-actual-output.png)

未操作用户真实桌面和设计母版，不声称实际 Windows 文件选择器操作、外部 TraceDraw MCP 校样/CDR 操作、打开 PDF 到默认外部查看器、双进程非配合覆盖、磁盘满或断电测试已通过。生产文件输出保持内置，M5 高风险业务未迁移。另见 [M4 安全边界](review-pdf-artifact-boundary.md) 与 [M1–M5 路线](business-plugin-migration-plan.md)。
