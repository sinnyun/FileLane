# 原生端架构审计：谁负责装配、写入与退出

基线：FileLane v0.1.17，提交 `59c8ee1` 加本次会话工作树，2027-01-02。结论是**沿用现有 Cordis 内核、宿主文件能力和包 Worker 适配，不再建一套插件管理运行时**。最值得先修的是配置写入一致性和注册项的清理归属，不是搬走某个业务模块。

范围：桌面启动及退出、无窗口内核、11 个编译工厂及模块映射、公共 IPC 常量和事件入口、核心服务、代表性的文件/缓存/资产库存储路径、扩展安装与任务生命周期。使用代码索引定位，再核对实际文件；例如索引为 `register_builtin_plugins` 返回两个调用方，但没有解析出所有闭包里的 spawn，工厂清单以源码检查为准。不是逐行审阅所有业务算法，也没有本轮原生性能、GUI 实测或用户现场故障的结论。

## 从一次启动看清边界

| 边界 | 已实现与证据 | 继续沿用它，而不添加… |
|---|---|---|
| 启动装配 | [桌面与 headless 入口](../../src-tauri/src/lib.rs) 都建立 BackendKernel、登记内置工厂、注册宿主命令、按配置启动。差异是 headless 等待启动完成、使用无操作的窗口和快捷访问控制器；桌面 setup 异步启动插件，另行注册管理员配置、窗口及 URI scheme。 | 不另写测试内核或动态加载 Rust ABI。首屏可能早于插件就绪，不能用 headless 的等待语义推断首屏状态。 |
| 根服务与插件 | [kernel.rs](../../src-tauri/src/core/kernel.rs) 在唯一根提供 BridgeRegistry、EventBus、HostPaths、AssetMediaRegistry。工厂保留 FiberHandle；[服务契约](../../src-tauri/src/core/services.rs) 中的索引、归档、媒体、缩略图解析等接口由对应所有者提供，`try_service` 或依赖注入解析。 | 声明服务不代表已注册。启用偏好不等于依赖就绪或命令可用；UI 不镜像依赖图。 |
| 内置清单 | 当前 11 个工厂：fs_indexer、fs_watcher、thumb_generator、archive_vfs、project_intelligence、project_library、tracedraw_bridge、review_pdf、order_pack、asset_vault、extension_host。[Cargo 特性](../../src-tauri/Cargo.toml) 决定编译；[模块](../../src-tauri/src/plugins/mod.rs) 及工厂决定装配；运行时配置仅启停已编译工厂。 | 不由设置或包清单新增原生工厂。未来的可选编译特性不必一律进入 default。 |
| 命令与事件 | `ipc_invoke → BridgeRegistry::invoke → register_typed`：按请求反序列化，在锁外调用异步处理器。[EventBus](../../src-tauri/src/core/bridge.rs) 提供进程内广播及 TauriEventSink；推送使用 `ipc:push` 信封。专用 URI、系统窗口/剪贴板通道与业务命令分开。 | 不建通用字符串路由器取代领域契约，不把传输信封当作业务事件；目录相同不证明载荷兼容或消息已送达。 |
| 独立包 | [extension_host](../../src-tauri/src/plugins/extension_host/mod.rs) 的 rows 是已安装配置；live 保存真实 Child Fiber/Runtime，errors 保存启用失败原因。安装/升级后包默认停用；开启时校验包并 spawn Child；停止时 stop、dispose；父级关闭先令 Runtime 失效，释放锁后等待 Child 清理。 | 包不拿根 Context，不直接向根注册工厂。持久化的 enabled 和运行中的 active 都应展示，不能合成一个布尔值。 |

## 资源、数据和执行归属

| 领域 | 谁持有，现有实现能做什么 | 不能推断出的保证 |
|---|---|---|
| 文件与提交 | [transfer.rs](../../src-tauri/src/core/transfer.rs) 负责选择目标、项目约束和 OS 操作；[workspace_publish.rs](../../src-tauri/src/core/workspace_publish.rs) 对工作区文档校验预期版本、重试短暂占用，保留原文件；[fs_walk.rs](../../src-tauri/src/core/fs_walk.rs) 是路径遍历检查的复用点。 | 完成一次工作区发布不等于所有业务输出都有事务与断点恢复。不要把项目写入权给只读工具，也不要用一套通用“文件事务”替换所有现成路径。 |
| 资产库/配置 | [VaultManager](../../src-tauri/src/plugins/asset_vault/session.rs) 拥有活动库会话，with_active_db 校验库 ID、持有读锁；[VaultDb](../../src-tauri/src/plugins/asset_vault/db.rs) 拥有本库 SQLite/WAL、表和迁移。扩展记录在 extensions-v1/installed.json，程序开关在 plugins-config.json，均不属于资产库。 | 移除包不意味着清除资产数据。库目录表 load_registry 在读失败或解析失败时回退空表，save_registry 用直接写；这是另一个可复用“保留损坏原件、原子替换”手段的调用方，不必合并数据表。 |
| 缓存/媒体 | [disk_cache.rs](../../src-tauri/src/core/disk_cache.rs) 复用磁盘上限、淘汰算法；[thumb_revision.rs](../../src-tauri/src/core/thumb_revision.rs) 负责输入修订。AssetMediaRegistry 以优先级及 ID 决定提供者；预览缓存检查提供者/版本及修订后发布，只淘汰自有名称。 | 共同的“选择淘汰项”不等于共用缓存键或共享目录。换实现后的旧缓存、可信变更戳缺失、跨盘策略需要单独验证。 |
| 前台/后台任务 | [Actions](../../src-tauri/src/plugins/extension_host/actions.rs) 对前台执行限流（4）、请求 ID 和取消令牌归属；Task::drop 比较同一令牌才清理映射。[Background](../../src-tauri/src/plugins/extension_host/background.rs) 维护规则及单个后台执行许可。Runtime 按包串行。 | 这是执行边界，不是所有业务的全局调度器。公共任务展示不获取执行所有权；只有确实存在跨执行器资源竞争且有测量时才统一预算。 |
| 生命周期和信任 | [worker.rs](../../src-tauri/src/plugins/extension_host/worker.rs) 检查进程权限、来源和输入限制；临时副本、超时和结果校验限制宿主接受的操作。[Windows 子进程](../../src-tauri/src/plugins/extension_host/worker_windows.rs) 用 Job 管其启动的 worker；[外部应用](../../src-tauri/src/core/managed_apps/lifecycle.rs) 拥有独立/受管启动的不同退出规则。桌面退出另执行内核 shutdown。 | 私有副本、包摘要和 Job **不是文件系统或网络沙箱**，包必须可信。不要用全局进程扫描清理普通外部应用；不要把受管工具和用户单独启动的软件混为一类。 |
| 可观测性 | boot_configured_plugins 对单项启动异常日志记录后继续；内置管理可读已启用 ID。独立包另有 enabled、active、error。 | 仅凭主程序已启动、或宿主列表存在，不证明某个能力可执行；诊断应读取所有者的实际运行结果，不新增一份“成功状态库”。 |

## 待处理风险与放行用例

以下是**由源码能确定的行为或可达窗口**，不是已复现的用户数据事故。本轮只补审计和自动化守卫，不改变生产行为。

1. **P1：插件配置存在整文件写入和读改写竞争。** [host.rs](../../src-tauri/src/core/host.rs) 的 HOST_WRITE_PLUGINS_CONFIG 接收整份配置；HOST_SET_BACKEND_PLUGIN 先改变运行态再读、修改、保存同一文件。[内核](../../src-tauri/src/core/kernel.rs) 对丢失/损坏/读取错误均可能给出默认值；固定临时名及最后 rename 不是并发合并。先保留原 JSON，区分首次启动与损坏，对字段级意图串行提交，持久化失败需知道实际运行态。**验收**：临时目录中并发前后端不同 ID 切换，两项都保留；同键冲突明确；磁盘写失败、非法 JSON 后文件字节不变，重开不把误读的默认值写回。不要新增总数据库。
2. **P1：同名注册所有权与关闭/再启用之间的窗口。** BridgeRegistry::register 后来者覆盖同名处理器，原 disposer 按名称删除；AssetMediaRegistry 也按提供方 ID 注销。BackendKernel::disable_plugin 从 active 移除后才 await dispose；enable_plugin 可在此间再次启动该 ID。**代码不能保证**旧清理不会误删新注册。优先在现有注册点加入所有者/代际判定或禁止重复注册；Actions::Task 的指针校验已有参考。**验收**：临时内核注册同名替代、延迟旧清理，再验证新处理器可调用；并发 disable→enable、重复停用、清理失败时，实际服务/active/错误一致。不要为此另写作用域系统。
3. **P1：包索引解析失败的影响过大。** [package::index](../../src-tauri/src/plugins/extension_host/package.rs) 将整份 installed.json 解码为 Vec 并循环校验；一行未知结构、重复 ID 或无效摘要可导致整个宿主 apply 失败。这不同于格式正确的单包启动失败（在 errors 记录后继续）。已有 save 使用临时文件 + sync_all + persist，宜复用。**验收**：两个良好包夹一个不兼容项，良好项仍可管理，坏项不启动且保留原始记录；整份文件无法解析时只读诊断，不用空清单覆盖。此为目标，不是当前能力。
4. **P2：事件名称一致并不等于进度可见。** [Rust 目录](../../src-tauri/src/shared/protocol.rs) 和 [TS 目录](../../src/shared/protocol.ts) 对齐；[前端桥](../../src/core/services/bridge.service.ts) 的 dispatchPushEvent 当前没有 tracedraw/review/order/apps 的 progress 分支，原生相应路径有 EventBus 发送。没有经过该分支 ≠ 业务任务本身不能执行。为需要投递的事件验证“真实名称和载荷 → 信封 → 订阅”，无消费者的明确标为保留或删除，不新建事件总线。
5. **P2：冷启动、停用耗时及互斥粒度尚无本轮基线。** BackendKernel::enable_plugin 持有 active 的异步锁等待 factory；Host::start 会校验磁盘包后启动子作用域，插件停用涉及等待现有请求退出。原生 shutdown 排空 HashMap，不保证依赖逆序。**验收**：零包/多包冷启动、禁用运行中的包、单包失败三组独立度量；观察其他插件查询延迟、旧结果是否丢弃、无残留进程。先记录量化结果再决定按 ID 串行、缩短临界区或分段加载；不因审计直接改装配顺序。

## 已有检查与如何复查

- 项目根目录 `bun x vitest run src/core/__tests__/cordis-native-guard.test.ts`。本轮在原有跨内置模块/根装配检查上，增加 **Cargo 声明→模块→工厂** 对齐与唯一工厂 ID 检查，以及 **Rust↔TS IPC 名称和值** 检查。基线 11 个工厂，两个公共目录各 132 条命令、15 条业务事件，Rust 另外声明传输信封。测试不把这些数量锁死。它检查实际源声明，不会枚举之外的动态注册命令、核对载荷布局、证明并发安全或运行所有特性组合。
- 同组纳入 `bun run guard:plugins`；TypeScript 全局入口为 `bun run typecheck`。需要原生验收时，在 `src-tauri` 而非仓库根运行 `cargo test --locked --offline --no-default-features --test zero_plugin_host`，使用临时目录；涉及真实 Windows worker 请沿用项目的 [既有扩展验收](../extension-host-acceptance.md) 和其前置条件。不要对日常资产库做损坏试验，不把前端 mock 当作真实进程退出证据。
- 本轮未改 Rust 运行逻辑、未运行生产数据测试、未发布新包。配置冲突/代际/索引隔离为下一阶段的原生放行用例。
