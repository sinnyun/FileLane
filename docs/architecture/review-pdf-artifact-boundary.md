# M4 审阅 PDF 纯产物边界与安全准备 · 2027-01-02

本次继续实施 M1–M4，**M4 只放行现有内置审阅 PDF 的纯编码与发布边界。尚未放行独立 Worker 的可写产物协议。** 未迁移母版生成、CDR/MCP 自动化或高风险 M5 业务；没有修改主机扩展 SDK、安装包清单种类或新增通用 V5。

## 实际入口与这次拆分

| 路径 | 责任 |
|---|---|
| [ReviewDeckPanel](../../src/plugins/feature-review-deck/components/ReviewDeckPanel.tsx) → `review:export-pdf` | 原页面选择、版本堆叠、顺序、标题、方向、目标容量和目标目录保持不变；该 UI 始终请求自动版本。原结果区现在显示真实生成页数、过大/缺页警告及原打开 PDF 操作 |
| [review_pdf](../../src-tauri/src/plugins/review_pdf/mod.rs) | 原 Cordis 命令；宿主解析有序原始页面，跳过不存在的源，按原机制可选调用 TraceDrawService 导出 CDR 临时 PNG、收集警告。未引入新的外部应用权限 |
| [pdf_writer](../../src-tauri/src/plugins/review_pdf/pdf_writer.rs) | 既有路径解码门面，读取图像、提供原进度文本 |
| [pdf_encoder](../../src-tauri/src/plugins/review_pdf/pdf_encoder.rs) | **纯函数候选**：已解码的有序图像、方向、目标容量 → PDF 字节、采用的 DPI/质量。沿用 A3 尺寸、页边距、JPEG DCT、5 阶梯 DPI 与质量二分，输出 PDF 1.4；没有文件路径、项目数据、Cordis Context 或文件发布。不同页面的输入顺序及原算法保持 |
| [output](../../src-tauri/src/plugins/review_pdf/output.rs) | 只由宿主拥有目标命名与发布。同目录临时文件写入、刷新、sync_all 后原子提交；自动版本使用 persist_noclobber，只有真实同名冲突才重选版本并重试，最多 32 次；未改变原版本命名。显式 `autoVersion:false` 仍保留原固定名原子替换语义（现有工作台不使用该模式） |

原缺陷已处理：自动版本两个任务可能挑中同名后互相覆盖；存在最大版本号可能溢出；跳过页面后请求页数不等于实际输出；即使最低质量仍超过目标，过去没有可见提示。现在自动版本拒绝覆盖现存产物，实际生成页面数来自编入图片数，最低可用 PDF 仍保留但给出超目标告警（目标容量是压缩目标，不是此前不存在的硬拒绝规则），已有缺失文件与 CDR 导出无结果警告一并显示。非 CDR 文件解码失败仍按原业务失败且不发布结果。

固定名称显式覆盖的契约与自动版本不同；同一固定名多次显式覆盖仍以最后一次成功原子替换为准，不假设非配合的外部进程会遵守宿主锁。没有删除原件或通过删除目标再写绕过 Windows ACL；失败临时文件由现有类型清理。用户源文件实际上不作为输出目标传入纯编码器。

## 为什么没有直接发布独立 M4 Worker

[现有 Worker](../../src-tauri/src/plugins/extension_host/worker.rs)仅支持固定 PNG、版本化模型 mesh 和受限只读报告；[包清单](../../src-tauri/src/plugins/extension_host/package.rs)种类没有产物能力。原生 Worker 默认 15 秒、输入副本至多 512MiB、报告回包至多 64KiB（媒体输出另有专门上限）；不能把 PDF 字节塞进报告字段、伪造 PNG 或借 mesh 路径写 PDF。Job 限制和只读输入副本不是完整 OS 沙箱，原生可信 EXE 仍以普通用户权限运行；管理员模式禁止 Worker。

若今后确有独立 PDF 编码升级收益，需要逐项通过以下具体门槛（这次**未声称已支持**）：

1. 专属最小契约：只接受宿主解析并按顺序生成的只读图片副本、方向及目标容量；区分业务目标大小和硬输出额度，明确页数、压缩输入总量、解码像素/内存、时限。现有路径级输入上限不能证明全组解码安全。先比较用公开成熟 PDF 解析库验证结构的必要性，再选最小依赖。
2. Worker 只接触私有临时根及唯一预定 PDF 输出；返回本请求身份、字节数、实际页数、采用 DPI/质量/警告。不传最终用户目录、项目数据库、CDR 工具句柄和原件地址。宿主独立校验临时文件位置、普通文件/重解析点、完整性、PDF 格式和页数；不能只检查扩展名、PDF 文件头或信任包自报摘要。
3. 重复源修订验证并保留输入快照；无效、超限、超时、取消、停用或更新失效立即舍弃暂存。不用第二个后台队列、不允许自动退回旧编码器再发布已提交的产物。当前 `review:progress` 只有消息，没有独立可取消 requestId；现有内置同步编码未新增取消。需要该能力时先扩展一个受控的具体契约再放行外置。
4. 原有自动版本发布与用户确认的固定名发布仍由宿主；原子提交点之前可回退至既有编码器而不留用户输出。发布后由领域业务记录真实结果，不跨实现重跑。必须用真实临时目录验证磁盘满、Windows 文件锁/ACL、双进程命名、临时路径逃逸、输出格式恶意测试、取消边界和失败原件 SHA。此次只证明局部并发/异常/纯函数，不声称全部上述壁垒通过。

## 母版拼版和 M5 保留

[tdraw](../../src-tauri/src/core/tdraw.rs)读取有上限的 gzip/JSON、定位唯一 TPL_ 组、替换图片和文字槽位、调整页面/层与资源、调用 grid 排布，再用 persist_noclobber 输出；[grid](../../src-tauri/src/core/tdraw/grid.rs)算法与模板资源数据紧密结合。模板生成可成为后续具体纯输出候选，但还需宿主先解耦变量引用和图片输入、密切验证结构、资源 ID 和源文件修订。当前模板服务与批量业务继续按原实现使用，并未交给 PDF 编码器或 M3 只读扫描 Worker。

CDR 打开/导图/MCP 仍由已有 TraceDraw 协作服务；批量生成、下单打包/真实文件操作与 ZIP、项目归档/恢复、Eagle 数据迁移及 AI 向量治理、高频浏览与画布状态继续保留内置。M5 不因 M4 的纯函数抽取而默认批准。

## 可复跑验收

- 项目根：`bun x vitest run src/plugins/__tests__/feature-review-deck.test.tsx src/core/__tests__/studio-workspace.test.tsx`；本轮 2 文件 3/3，通过。实际工作室和审阅组件、模拟 IPC，验证原命令及结果的警告可见。
- 从 `src-tauri`：`cargo test --locked --offline --lib plugins::review_pdf:: -- --test-threads=1`。包含既有压缩验证、纯字节输出、A3 方向/页序/交叉引用表、原件字节不改、8 次并行自动版本不重名、固定名称覆盖兼容、版本号上限安全失败及[真实 headless Bridge](../../src-tauri/src/plugins/review_pdf/artifact_tests.rs) 两个隔离目录场景。本轮统一 Cargo 构建完成后，直接执行同一 lib test 筛选 `plugins::review_pdf::`：原生 **8/8 通过（9.59 秒）**，包括实际 Bridge 并发发布、跳过缺失页、原件字节保留、容量目标不可达的提示与结果保留。为避免并行重复编译，上述命令用于以后单独复跑。
- 没有对真实用户 PDF、设计母版或 CDR 执行改写，也没有操控桌面；未验证实际 Windows CDR 自动化、恶意 Worker 产物、耗尽磁盘、断电或跨进程非配合覆盖。后续外置审核需逐项达标。

相关：[迁移路线 M4/M5](business-plugin-migration-plan.md)、[统一插件体系](../plugin-architecture.md)。
