# M3：TraceDraw 模板结构化读取与双入口验收

## 1. 现状与必要边界

本次只外置可有回退的只读模板结构提取，不迁移写入、绘图、批量生产或其它业务插件。实际可共用的结果有两个消费者：

- 资产库/快捷资产库右侧档案属性的「扫描槽位」：`feature-public-archive/logic/store.ts::scanTemplateSlots` 通过既有 `public-archive:inspect-file` 调用，保存到原有 `PublicArchiveEntry.templateSlots`。
- 工作室 → 批量物料生产：`feature-project-scaffold/components/BatchWorkbench.tsx` 与 `batchWorkbenchModel.ts::masterSlots` / `tableModel.ts` 读取同一资产库服务的模板槽位，为实际 TPL_ 组生成动态字段。重复变量由工作室现有视图规则聚合；原始扫描结果仍完整保留重复和顺序。

不建立第二份模板目录、业务状态、浏览服务、任务队列或数据格式。工作室生成仍使用宿主内置代码及现有流程。CDR 既有方式完全保留，不通过此扩展执行 MCP。

## 2. 正常使用（默认原行为）

1. 资产库中选择 .tdraw 母版（或快捷资产库中的已登记模板），找到右侧「扫描槽位」；默认选「内置扫描器」。
2. 如需试用扩展：设置 → 插件管理 → 已安装扩展；通过本地 ZIP 安装下面独立包，再启用。安装不自动启用，也不改变谁负责扫描。
3. 回资产库同一入口，选择「TraceDraw 模板变量扫描（扩展）」后按「扫描槽位」。选项保存在已有的本地 preference 机制中，可随时切回「内置扫描器」。不需手工改 JSON。
4. 工作室的母版、组、表格变量从原档案重新读取，不另执行一次声明扫描。
5. 选定扩展被禁用、卸载或未加载时，选择器标明当前使用内置；后端收到旧选择也会使用内置并提示。外置任务在开始后执行失败/被停用/发现源变化时，不悄悄调用另一个解析器，返回警告且不提供槽位；档案保留上一次成功槽位。只有真正成功返回的空数组才清空槽位。并发扫描时，较早的迟到响应不能覆盖同一条目的更新结果。

试用文件（本地暂存，不在当前正式扩展目录）：

```text
F:\AI\geren\FileLane-Extensions\dist\tdraw-template-scan\io.filelane.extensions.tdraw-template-scan-1.0.0-windows-x86_64.zip
SHA256 4267959927783990e3aacf95e466eecb5afcc44f8ad2eee1f8989448ba26f7b4
312795 bytes
```

## 3. 安全/兼容合约

- 使用现有 Cordis `TemplateScanService`（可选的原生 extension-host 服务），不存在重复的可执行注册表。按明确的扩展 ID/能力 ID 找到当前活跃 child/runtime，再走既有前景任务限额、包校验、Windows Job 进程限制、进程超时和取消。任务被丢弃、宿主关闭或子扩展停用时，取消控制沿原机制终止 worker。
- 仅协议 5 + 一个明确 `template_scan` + 唯一格式 `tdraw`。旧 V1–V4 的媒体/报告/3D 合约不变，不允许声明错配或把扫描器当成报告/媒体 worker。请求为 `{path, scanTemplate:true, templateScanner?:{id,capabilityId}}`；不接收脚本、MCP、任意命令、URL、输出用户路径。
- 非管理员现有进程边界，不冒充 OS 沙箱。源文件在私有工作目录内生成只读副本（普通文件、≤512MiB，检测复制期间修订）；JSON/gzip 解压最多128MiB。worker 最终只输出宿主固定的 `slots.json`（≤4MiB，≤10000）。宿主校验结构、类型、组/页码顺序、组名重复、字段长度和路径；再次核对当前 runtime 身份和源修订后发布。文本/图片同名变量保留原始次序。
- 现有 `tdraw.rs` 生成及内置回退共用提取出的 `src-tauri/src/core/tdraw/read.rs`。独立 worker **按版本复制完全相同的只读解析源，不复制生成/写入逻辑**。独立仓 `extensions/tdraw-template-scan/verify_parser_parity.py` 对两个源文件进行 CRLF/LF 标准化的逐字节比较；本轮标准化 SHA256 为 `4c0da8bd6b51d0f1c590ede3185dd99746b5a884b49a8da264f47e4f3d70ea39`。演进解析规则前需通过此检查以及下述真实 host 输出等价测试。
- 正式旧宿主不支持协议 5。独立仓发布脚本设 `CATALOG_MAX_PROTOCOL_VERSION=4`：允许本地 build/test，但 CI 计划不会发布；合并正式目录会拒绝协议5 ID，旧目录不添加 staging。新版宿主正式发布并批准后才能升门槛。当前不发布、不更新 GitHub、不写实际用户配置/素材目录。

## 4. 重复验证

本轮独立包（真实 Windows EXE，非 FileLane 主程序）：
- SDK 专用协议测试 1/1（固定输出、不可覆盖、源不改）。
- scanner Rust parser 自测 2/2（JSON/gzip、分组、多变量、空/失败）。
- 标准 ZIP 的 `check_packages.py tdraw-template-scan` 15/15，包含错协议/能力/操作、非法输出/大小、既有输出不覆盖。
- 发布计划回归 10/10（旧协议 V1–4、V5 staging 不发布、版本不回退），源 parity 通过；实际 staging fragment merge 拒绝、正式目录哈希前后一致。全仓不重建旧包，已有 9 个独立真实 ZIP 运行检查 **260/260**（包括旧协议 1/2/3/4 和新协议5）。

宿主实际 Bridge 测试：`plugins::extension_host::template_scan::tests` 3/3，标准 ZIP 真实 opt-in 1/1（1.56秒），宿主相关18/18（2条 opt-in 未在此批执行，M3 actual 另跑），原 TDraw grid1/1。实际 IPC 使用隔离配置：

```powershell
$env:FILELANE_EXTENSION_TEST_TDRAW_ZIP='F:\AI\geren\FileLane-Extensions\dist\tdraw-template-scan\io.filelane.extensions.tdraw-template-scan-1.0.0-windows-x86_64.zip'
cd F:\AI\geren\FileLane\src-tauri
cargo test --offline --lib plugins::extension_host::template_scan::tests
cargo test --offline --lib actual_template_scan_package_and_fallback -- --ignored --nocapture
```

真实 host 使用临时 JSON/gzip 3 组 2 页 fixture：8 个槽位（含 Unicode、两次姓名、Logo、默认文字）完整对比内置输出；空模板成功，损坏与重复组失败；禁用/卸载回退，原文件逐字节未改。标准包复测已使用上面的正式命名 staging 路径。前端真实 Cordis store 定向4/4（warning保留旧槽位、成功空结果清空、重复扫描迟到不覆盖、Studio最新动态字段及协议能力隔离）；Chromium 用户入口9/9（实际资产库/快捷资产库界面与工作室、扩展选择、错误/启停、晚到，IPC 使用实际独立 worker 的扫描结果夹具而非原生桌面直接点击）。不宣称对实际用户真文件批量生成或图形化 TraceDraw MCP 调用进行验收。

前端定向测试：`bun x vitest run src/plugins/feature-public-archive/logic/templateScan.test.ts`。原生 Bridge 与 Chromium 分层验收，不等同完整实机 GUI 端到端；Worker扫描过程中的主动取消依托已有 Runtime/Task取消机制，本阶段未单独构造 M3 超时或中途源文件变动的真实探针。

独立仓复测（无需编译主程序）：

```powershell
cd F:\AI\geren\FileLane-Extensions
python scripts/extensions.py build tdraw-template-scan --offline
python scripts/check_packages.py tdraw-template-scan
python scripts/test_release_planning.py
python extensions/tdraw-template-scan/verify_parser_parity.py F:\AI\geren\FileLane
cargo test --offline --manifest-path extensions/tdraw-template-scan/Cargo.toml
cargo test --offline --manifest-path sdk/rust/Cargo.toml
```

Windows 当前机器 Python 3.12 标准库缺少 difflib，发布规划测试采用已安装的 `py -3.11 -S`，不需要修改系统 Python。
