# FileLane 第 5 项 · 业务能力迁移实施与验收

日期：2027-01-02。依据 [原始逐项迁移规划](business-plugin-migration-plan.md)，在 [统一插件架构](../plugin-architecture.md) 和 [第 1–4 项整合验收](integration-acceptance.md) 的基础上，用户明确批准执行第 5 项。

**本轮实际完成：复用原有文件工具、两个独立专业格式只读包、一项可切换的模板结构化解析包，以及内置审阅 PDF 的纯编码/安全输出边界。** 仍由主程序拥有真实文件操作、工作区 UI、生产提交、数据库和原生服务。原规划中的 M4 外置产物 Worker 和 M5 复杂业务迁移未放行，并非已经全部被拆走；当前不会删除已可用的旧实现。

## 1. 实际成果与当前可用范围

| 阶段 | 本轮落地 | 明确保留或暂不支持 |
|---|---|---|
| M1-A/C：共享入口 | 原生多算法文件校验、已有 SHA256 和 Text Lens 报告经既有文件工具贡献进入共同菜单；普通媒体扩展支持显式预览，复用 3D 的悬浮框架 | 原生 SHA-256/SHA-512/CRC32、真实路径、进度/取消、原系统 QuickLook/双击均保留；不重复开发已发布扩展。不以静态波形替代原音视频播放器 |
| M1-B：印刷尺寸 | 独立 `print-dimensions` 1.0.0，V2 PNG/PSD/PSB 尺寸、X/Y PPI、毫米及密度来源；检查器和多文件工具 | 原生 ORDER_INSPECT_FILE 和下单工作流不换实现，输出仅是显示型报告。不声称 V2 能作为结构化下单参数 |
| M2：图像元数据与预览 | 独立 `image-metadata` 1.0.0，V2 JPEG/TIFF 编码尺寸、Exif 方向、X/Y PPI、密度来源、页数；已有媒体扩展和缓存无回退 | 新两包都是 report-only，不接管缩略图、无像素写入。系统和成熟解码快路径、已有 SVG/PNM/3D 选择策略保留。OCR、全文文档及任意新格式扩展不是本轮成果 |
| M3：结构化模板扫描 | 独立 `tdraw-template-scan` 1.0.0，专属协议 5、唯一 `template_scan` 能力；读取宿主固定输出中的有序模板变量，资产库与工作室用同一既有领域类型 | 默认原内置扫描，可显式试用。保留读取失败时上次成功槽位、禁用回退、旧格式及原批量生成。旧目录不发布 protocol 5；不允许声明为 V1–V4 媒体/报告或通用脚本 |
| M4：纯编码与宿主发布 | 原审阅 PDF 已解码图像 → 独立纯编码模块；真实自动版本避免覆盖、同目录暂存/原子提交、真实页数/缺失页/过大提示 | 仍是 FileLane 内置执行器，**没有外置 PDF 写入协议或独立 PDF Worker**。真实目标、权限、命名、输出和生产任务归宿主；继续使用原来的母版拼版、CDR/MCP 和下单生成 |
| M5：高风险业务和执行器下线 | 保留现行原生/内置实现，新的只读能力通过明确选择停启 | 不迁移画布、文件索引/监听、项目与资产库数据库、Eagle 目录迁移、AI 向量与治理、归档分卷和 ACL、外部程序管理、真实文件事务。没有删除旧执行器或默认替换关键业务 |

## 2. 现在怎样使用

### 安装和管理三个新独立包

它们在同级 FileLane-Extensions 仓库已按标准 Windows x64 ZIP 生成，仍为**本地测试版交付物**；没有将这些版本推送 GitHub、发布 Release 或改写旧正式 catalog。不能在已发布的旧版 FileLane 中直接假定 protocol 5 可用。先使用包含本轮代码的 FileLane，再进入 **设置 → 插件管理 → 已安装扩展 → 从 ZIP 安装**，选择下表的 ZIP，安装后自行启用。安装不自动启用或授予生产写入权限。

| 包 | 稳定 ID / 协议 | 标准 ZIP 路径（相对 `F:\AI\geren\FileLane-Extensions\dist`） |
|---|---|---|
| 印刷尺寸与分辨率 | `io.filelane.extensions.print-dimensions` / V2 | `print-dimensions/io.filelane.extensions.print-dimensions-1.0.0-windows-x86_64.zip` |
| 图像元数据 | `io.filelane.extensions.image-metadata` / V2 | `image-metadata/io.filelane.extensions.image-metadata-1.0.0-windows-x86_64.zip` |
| TraceDraw 模板变量扫描 | `io.filelane.extensions.tdraw-template-scan` / 专用 V5 | `tdraw-template-scan/io.filelane.extensions.tdraw-template-scan-1.0.0-windows-x86_64.zip` |

独立目录同时保留 `*.zip.sha256`、版本 entry.json 和各能力自测。最终本机 ZIP 摘要与大小（不是已发布 GitHub 资产）：

| 包 | 字节 | SHA-256 |
|---|---:|---|
| print-dimensions | 235785 | `cb97be30cbdebfd603d60896fa54b2ecda06bff539e85bd10a0634d929751d8c` |
| image-metadata | 396798 | `cd7c5498073973d54f341bfbd7bd7b81ad4b486203aca29c34e8d4db8aa581d6` |
| tdraw-template-scan | 312795 | `4267959927783990e3aacf95e466eecb5afcc44f8ad2eee1f8989448ba26f7b4` |

### 在工作区中调用

1. **文件校验、内容统计：** 浏览、画布等现有共享文件菜单中选择「多算法文件校验（FileLane 内置）」；运行原三算法、原进度和取消。已有 File Integrity、Text Lens 启用时看到它们自己的 SHA256 或文本统计项，不重复注册同名行为。原生入口不因独立 Worker 的 16 文件／512MiB 复制限制而隐藏；包工具仍遵守自己的输入限制。
2. **印刷尺寸、照片属性：** 选中 PNG/PSD/PSB 或 JPEG/TIFF，查看原右侧检查器。支持的文件同时可从右键、浏览的文件工具、项目库在线文件操作等已有入口执行批量报告。离线文件、目录、混选不合法格式、虚拟节点不会悄悄执行一部分。缺密度时印刷尺寸报告明确标注 72 PPI 默认估计；图像元数据报告未知密度为 null，保留 EXIF 原始方向，不旋转或改写源。
3. **媒体预览：** 在已有独立静态提供方支持的真实文件上选择「扩展预览」，使用原通用浮窗，3D 仍叫「查看 3D 模型」。快速预览、系统打开与原音视频播放器保持。停用媒体包才撤销该能力；新只读报告包不接管常用缩略图。
4. **模板扫描：** 资产库或快捷资产库选择已登记 `.tdraw`，右侧「扫描槽位」附近默认内置。启用新包后在同一选择器选「TraceDraw 模板变量扫描（扩展）」再扫描。工作室「批量物料生产」读取原资产记录的槽位，按照模板动态生成表格；不需要在设置页运行生成工具。切回内置即可重试。外置执行开始后失败返回明确警告，不假装扫描成功、不覆盖旧槽位；只有成功的空数组才清空槽位。
5. **PDF 审阅：** 工作室 → 审阅合 PDF，沿用原选页、排序、方向、目标目录与压缩目标。自动版本不会覆盖先前 PDF；结果显示实际生成页数和缺页／容量未达标警告。若最低压缩后仍超过目标，保留已生成的 PDF 并提示，不声称满足了容量目标。没有额外安装 PDF 包的步骤。

主要截图：[专业格式浏览/画布/资产/项目库](business-extension-ui-evidence/README.md)、[媒体浮窗](media-migration-evidence/)；模板扫描 [UI 验收说明](template-scan-acceptance.md) 及 [实际 Worker 回放夹具](template-scanner-ui-evidence/worker-slots.json)。

## 3. 实测验证（分层，不重复累加）

| 验收层 | 测试结果 | 证据与范围 |
|---|---|---|
| 共享文件工具、静态预览和旧工具回归 | **24/24** 定向 Vitest（4 个文件） | [M1-A/C 实施](shared-file-capability-m1.md)，真实 React/Cordis + 模拟 IPC，含原生 hash/status/cancel 的同一 job、音视频播放、独立报告选择与启停 |
| 两个新 V2 专业报告 ZIP | **66/66** | Windows 实际独立包 EXE，PNG/PSD/PSB、JPEG/TIFF 的真实文件、异常报告与独立格式/输入校验；[专业报告真实响应](business-extension-ui-evidence/worker-reports.json) |
| 浏览／项目画布／资产／项目库（报告） | **14/14** | [四工作区证据](business-extension-ui-evidence/README.md)、[结果](business-extension-ui-evidence/results.json)。真实 Chromium UI 和 Cordis，通过 IPC 重放真实独立 Worker 响应，包含有序批量、故障、混选、禁用/恢复、任务历史，不等于桌面 GUI 直接调用 Worker |
| 静态媒体 UI 兼容 | **7/7** | [媒体与快路径验收](media-migration-acceptance.md)、[浏览器结果](media-migration-evidence/media-migration-browser.json)，真实 Chromium、模拟 IPC |
| 原 3D 浮窗回归 | **8/8** | [3D 菜单结果](media-migration-evidence/legacy-3d-menu-results.json)，真实 Chromium、模拟 IPC，包括拖放/八向缩放/取消/停用 |
| 原生专业报告 + 历史媒体 | **1/1，12.43秒** | [真实 Windows Bridge 验收](media-migration-acceptance.md) 使用五个真实标准 ZIP（新报告二、历史 SVG/PNM/3D 三），实际安装、启用、文件报告/媒体渲染、缓存、停用和重启，真实临时文件 SHA/mtime 保持 |
| 专用模板协议 5 | **15/15** 标准 ZIP；原生契约 **3/3**；实际 native opt-in **1/1，1.56秒** | [模板扫描验收](template-scan-acceptance.md)。实际 Windows Bridge、独立标准包与内置 JSON/gzip 输出比对，槽位顺序、重复变量、中文字段、空结果/失败、禁用卸载回退、母版字节未改 |
| 模板宿主相关回归 | **18/18**（包含上面的原生契约 3 例，不累加）；原有 tdraw grid **1/1** | 同上，原有生成路径保持；没有执行完整用户母版生产或实际 CDR MCP |
| 模板实际 UI、状态与工作室 | Chromium **9/9**、Cordis store **4/4** | 模拟 IPC 重放三组真实独立 Worker 的输出；资产库/快捷资产库/工作室、默认/显式选择、失败/禁用回退及较早迟到扫描不覆盖新结果；额外检查畸形 protocol 5 不派发媒体。[UI 夹具](template-scanner-ui-evidence/worker-slots.json)、[模板验收](template-scan-acceptance.md) |
| 审阅 PDF 内置纯编码与宿主发布 | Rust **8/8**、前端 **3/3** | [PDF 产物边界](review-pdf-artifact-boundary.md)；真实临时目录 Bridge、并行版本无重名、A3 页序与方向、固定名兼容、原件保留、跳页和容量警告；前端真实组件模拟 IPC |
| 最终共享门禁 | 架构守卫 **98/98**；TypeScript 通过；7 个关联定向文件 **37/37** | 只对本轮及关联功能执行定向测试，不通过全量测试来代替具体入口验收；和上述 Vitest 有交集，不累加 |
| 独立仓旧/新全部包联合回归 | **260/260**（9 个独立包）、发布规划 **10/10** | 复用原 V1–V4 的既有 ZIP，不重新构建旧包，新增 V2 / V5 分别按专用能力验证；其检查与上面的局部包测试存在交集，不相加。另 M3 store + 既有服务定向 **14/14**，TypeScript 复测通过 |

以上数据按测试层报告，不把 Chromium 的真实组件点击当作 native 执行或正式桌面 GUI。Windows native Bridge 和独立包本轮均使用隔离临时目录、自生成文件和普通权限；不针对用户真实库或实际外部协作工具执行。

### 媒体性能边界

两份新的 V2 报告不声明 thumbnail/preview，原生十种内置签名（JPEG/JPG、PNG、PSD/PSB、PDF、RAW/DNG、TIF/TIFF）未变化，SVG/PNM/3D 沿用历史提供方。[真实冷／热原始记录](media-migration-evidence/native-migration-metrics.json)：

| 小型合成文件场景 | 冷端中位数 | 热端中位数 | 样本（冷／热） |
|---|---:|---:|---:|
| JPEG 原生缩略 | 59.685 ms | 47.491 ms | 1/1 |
| PNG 原生缩略 | 75.859 ms | 51.712 ms | 1/1 |
| 印刷尺寸检查器 | 126.453 ms | 1.092 ms | 4/4 |
| 图像元数据检查器 | 170.796 ms | 1.104 ms | 4/4 |
| 旧 SVG 扩展 | 457.978 ms | 2.711 ms | 1/1 |
| 旧 PNM 扩展 | 298.562 ms | 2.723 ms | 1/1 |
| 旧 3D 扩展 | 1166.434 ms | 2.773 ms | 1/1 |

这是同一轮真实小型文件的局部冷/热记录，不是版本 A/B；没有足够样本对整机性能、复杂设计图、RAW/PSD/PDF 全量解码或百万资产库的速度作保证。未来若独立媒体提供方声明与系统/内置格式冲突，还须审查既有原生优先级机制，不能从本次两个 report-only 包推断任意第三方扩展不会影响快路径。

## 4. 重复开发和验证入口

- 主程序：[M1 共享入口](shared-file-capability-m1.md)、[M2 原生/浏览器预览](media-migration-acceptance.md)、[M3 模板协议/兼容](template-scan-acceptance.md)、[M4 PDF 安全边界](review-pdf-artifact-boundary.md)。内含原生 Bridge 命令、环境变量、相同样本、测试脚本与结果判断。
- 真实 Chromium 脚本：[专业格式四工作区](../../scripts/test-business-extension-ui-browser.py)、[媒体](../../scripts/test-media-migration-browser.py)、[模板扫描](../../scripts/test-template-scanner-browser.py)。使用 mock IPC 或回放已捕获的真实 Worker 结果，不用桌面真实用户数据。
- Windows 原生专项：[扩展业务迁移测试](../../src-tauri/tests/extension_business_migration.rs)、[模板扫描](../../src-tauri/src/plugins/extension_host/template_scan.rs)、[PDF 产物](../../src-tauri/src/plugins/review_pdf/artifact_tests.rs)。视改动选跑，无需每次全量编译测试。
- 在独立仓 `F:\AI\geren\FileLane-Extensions` 内分别构建 `print-dimensions`、`image-metadata`、`tdraw-template-scan`；各自独立 manifest、Cargo.lock、真实 fixtures、README 和验收脚本。运行 `python scripts/check_packages.py 扩展目录名` 做针对性真实 ZIP 与 EXE 测试。M3 还需运行两个仓共享只读解析原文的 `verify_parser_parity.py`，保持内置/外置同语义。
- 主程序根目录全局结构守卫 `bun run guard:plugins`、`bun run typecheck` 仍保留。修改对应入口只复跑直接相关的 UI/Native/SDK，用具体失败信息修复后重新验证。

## 5. 回退、发布与保留边界

1. 三个新包均默认不启用，设置内可停用／卸载；停止贡献后原有文件操作和工作区继续。模板扫描明确选内置；外置已开始失败不自动再执行一次。旧模板槽位与用户源数据由现有业务记录保护。
2. 原生 JPEG/PNG/设计文件快路径、原生多算法校验、原下单尺寸、旧生产/批量实现保留。M4 仅纯编码模块拆分，原文档 UI、原输出语义仍工作；外置生成/写盘/任意文件事务不从 V2 或 V5 扩展。
3. protocol 5 此处是专属只读扫描，绝非万能生产协议。旧正式目录仍只允许 V1–4，V5 staging 不能上架，须宿主支持正式发布并另行确认。文件哈希仅证明本地发布物的内容，不代表签名或系统级安全沙箱。
4. **暂未验收或放行**：任意外置可写产物、完整 Windows CDR/MCP 自动化、OCR/其他未来格式、真实大素材全量扫描、磁盘满/电源故障恢复、非配合进程争用、真实用户数据和生产性能；没有为了完成迁移数量而关闭或卸载高风险内置能力。

这次第 5 项以可控收益为完成标准：新的普通只读能力可以独立安装／启停／迭代，原有 FileLane 结构和日常使用不需要迁移或重建。未自动修改用户配置、未操作真实资产、未推送项目或触发 GitHub 构建。
