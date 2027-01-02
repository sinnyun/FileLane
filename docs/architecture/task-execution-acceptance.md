# A3 任务执行与状态整改 · 2027-01-02

本轮复用现有 Cordis TaskService / TaskPanel；未建立调度器、任务库、任务协议 V5，也未迁移专业业务。A3 的实际交付是修复已经观察到的任务状态、归属与取消边界，不承诺所有任务具备断点恢复。

## 原问题与修复

| 路径 | 原问题 | 现在的规则 |
|---|---|---|
| [TaskService](../../src/core/services/task.service.ts) | 完成、失败或取消后仍可被迟到进度/终态覆盖，取消回调保留在 Map | 记录只从 running 进入一个终态，迟到回复不改变终态；终态释放取消回调与缩略图跟踪 |
| [TaskPanel](../../src/core/shell/TaskPanel.tsx) | 点击取消直接调用执行器回调，可重复点击；无法区分请求与结果 | 统一 `requestCancel(id)`；请求期间仍为 running，按钮显示“已请求取消”；拒绝或异常可重试；仅执行器终态改变结果 |
| 目录扫描 | 原生 registry 重建可重复 `scan-1`，旧事件与新扫描冲突；取消完成的已索引数量在 UI 丢失 | [ScannerRegistry](../../src-tauri/src/plugins/fs_indexer/scanner.rs) 的 ID 使用进程级序列，取消标记仍按实际实例隔离；取消记录显示实际处理数量，不猜测总量 |
| 缩略图批次 | 重复条目转给新批次后，旧批次可能永远 running，或误把转移条目计作生成 | 保留现有唯一所有者和待处理集合，追踪转移数量；旧批次待观察条目耗尽后记录为取消/转入新批次，不虚增已生成数。此处仅改变显示跟踪，不隐含取消 native worker |
| [ExtensionToolRunner](../../src/plugins/feature-extension-host/logic/toolRunner.ts) | 有独立报告状态但没有共享任务记录，关闭报告后可在旧 IPC 未结束时立即重复提交 | 按原生随机 requestId 创建一条共享任务记录，报告及任务面板共享取消状态；显式关闭旧报告仍请求取消（原有语义），普通界面不挂载不等于终止任务 |
| [BackgroundJobStore](../../src/plugins/feature-extension-host/logic/backgroundJobs.ts) | 取消拒绝或异常使 cancelling 永久锁定；旧请求取消响应可写入新请求 | 只更新仍匹配 requestId 的 pending；拒绝和异常解锁重试，ack 成功仍等待原生运行结束 |

原生 tool IPC 的 cancel 返回布尔值是**请求受理**，不是进程停止。明确返回“任务已取消”时才显示取消；其他含多种原因的原生错误保留为失败，不猜测原因。若取消到达前执行已经成功，历史仍记录实际完成。宿主停用/重启可产生新实例，但旧报告不复活，旧任务用自己的 requestId 收束。

后台规则仍由 native Background 独立持久化和调度，不因为打开/关闭设置而运行。其现有 run 响应是规则快照而非带请求 ID 的独立终态；规则变更、禁用与完成可能竞争，不能据此虚构公共任务历史。本轮只修复已有 UI 取消控制；待需要独立后台请求历史时，再改原生最小结果契约，避免把同一规则重复写入两套状态。

## 已验证范围

```powershell
bun x vitest run src/core/__tests__/task-lifecycle.test.ts src/core/__tests__/task-panel-and-thumbs.test.ts src/core/__tests__/project-background-sync.test.ts src/plugins/feature-extension-host/logic/toolRunner.test.tsx src/plugins/feature-extension-host/logic/service.test.ts src/plugins/feature-extension-host/logic/backgroundJobs.test.ts
```

**最后一次定向运行 6 文件、31/31，通过。** 新增 8 项：TaskPanel 真实点击及重复请求/拒绝/终态、迟到 scan 事件、重叠缩略批次，扩展工具同一 Cordis 实例的执行/取消/旧报告、旧 owner 禁用及父作用域重建、后台取消拒绝/异常、后台旧响应竞争。前端使用真实 Cordis、真实报告及任务组件和模拟 IPC，原有项目扫描、缩略图、扩展宿主及后台用例也通过，不是实际 Windows Worker 性能或磁盘生产验收。

目录扫描新增原生单测 `scan_ids_do_not_repeat_across_plugin_registry_generations`，验证新旧 registry 的 ID 和取消标记互不交叉，纳入本轮共享 Rust 构建门禁。单测不需真实文件。原生其他任务并发、断电恢复、跨进程自动重试和资源预算并未因本轮自动得到保证。

以后只有实际消费者需要跨后台/前台共享结果、可恢复执行或自动重试，并出现两个足以证明复用的样本后，才继续扩展已有任务服务；不提前建设全局任务协议或存储。
