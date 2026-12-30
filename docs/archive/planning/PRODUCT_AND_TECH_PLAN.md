# FileLane 完整产品与技术规划（可断点续作）

> **历史资料（对应原方案/当时阶段，不是现行功能清单）。** 已按 0.1.3 归类至 [历史索引](history/README.md)，原始过程和验收结论保留。旧轨道/泳道已归档；当前实际功能、界面与代码以 [现行文档中心](README.md)、[功能手册](CURRENT_FEATURES.md) 和 [架构索引](ARCHITECTURE_CURRENT.md) 为准。

> **目标项目**：`F:\AI\geren\FileLane`（Tauri 2 + Rust `cordis-rs` + React 19 + React Flow + `cordis`）  
> **最后更新**：2026-12-27  
> **当前续作锚点**：**S0–S6 全部阶段已完成！** 可直接在真实项目上运行验收。

---

## 进度追踪（断点续作清单）

- [x] **S0**：基线减法（默认关闭 `feature-stage-workflow`、`feature-file-relation-card`；精简 `FolderNode.tsx` 常驻按钮条，视图切换收敛至右键菜单）
- [x] **S1**：Rust `project_intelligence` 插件（L0 + L1 规则引擎 + 文件夹自带规则 + 连号图集折叠 + 跨会话需复核 + IPC 与单测）
- [x] **S2**：文件夹「只看当前版本」与连号图集折叠 UI + 文件夹规则右键设置
- [x] **S3**：画布内 **「物料轨道视图」**（顶栏 `空间目录 | 物料轨道` 一键切换，行 = 物料与子分支、列 = 设计→制作→下单及可选资料/导图、格 = 真实文件缩略图卡片 + 画布透镜 + 双击系统软件打开最新稿）
- [x] **S4**：底部演化链条接通自动推断 + 虚线边一键确认/拒绝 + 文件夹跨目录关联数徽章
- [x] **S5**：发出记录弹窗 + 缩略图 3 角标（已发/复核/折叠数）+ `.filelane/project.json` 持久化闭环
- [x] **S6**：轻量本地智能增强（同义物料名归一化建议 + 无词文件 dHash 视觉匹配，零外部模型依赖）

### 中断后如何重新开始
1. 查看上方第一个未勾选的阶段 `[ ] Sx`。
2. 对照第 6 节对应阶段的产出与验收标准继续实现。
3. 每次收尾必跑：
   - `bun run typecheck`
   - `bun run test:web`（含 `architecture-guard.test.ts`）
   - `cargo test --manifest-path src-tauri/Cargo.toml`
   - `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --test zero_plugin_host`

---

## 一、产品定位与四条防膨胀红线

### 1. 一句话定位
**FileLane 是生长在无限画布上的项目文件管理器**：磁盘照常按习惯分目录，用户在 CDR / PS / Blender 里照常另存和导出，FileLane 在后台把散落的文件按 **「物料 × 演化链」** 自动串起来，在几百份文件里一眼回答：
1. **最新稿在哪？**（一键定位或直接打开）
2. **还有什么没做完？**（哪些物料/分支还没下单或未发出）
3. **我改了这个，影响谁？**（哪些下游稿或已发出文件需要复核）

### 2. 两种工作模式边界（延续现有双模式）
| 模式 | 适用场景 | 启用的能力 |
|---|---|---|
| **浏览模式（Browse）** | 日常翻硬盘、临时找文件 | 纯 1:1 文件夹视图 + 地址栏 + 面包屑 + QuickLook，零项目概念、不写任何文件 |
| **项目模式（Project）** | 20～30 物料、数百文件的真实设计项目 | 无限画布 + 空间文件树 + 自动折叠 + 物料进度 + 演化链条 + 发出记录（仅写 `<root>/.filelane/project.json`） |

### 3. 四条不可违背的红线
1. **概念上限 3 + 1**：持久化业务概念只有**文件、演化边、物料、发出记录**。阶段、最新版、进度、需复核、目录配对全部实时推算。
2. **零前置录入**：打开任意现有项目文件夹立刻生效；不要求先建清单，不要求在 FileLane 内点击「推进阶段 / 创建分支」来记录关系。
3. **视觉噪音上限**：
   - 文件缩略图常驻角标最多 **3 种**：`已发出`、`需复核`、`推断未确认（虚线）`。
   - 文件夹卡取消常驻多视图按钮条，不弹出大排操作按钮；次要命令统一进右键菜单和快捷键。
4. **AI / 自动推断不越权**：
   - 永不自动移动、重命名或删除磁盘文件。
   - 永不把自动推断当成「已发出 / 客户已确认」。
   - 用户手动建立的关系永远高于推断；用户拒绝过的推断永久不再复现。

---

## 二、3 + 1 数据模型与 `.filelane/project.json` 持久化契约

### 1. 持久化 vs 实时派生
- **持久化**（`<rootPath>/.filelane/project.json`，通过 `WorkspaceDocument.intelligence?` 扩展，100% 向后兼容旧文件）：
  - `items` / `relations` / `viewport`：画布位置、手动摆放与手动连线。
  - `intelligence.folderRules`：项目级目录规则覆盖（缺省继承全局默认规则 `config_dir/folder-rules.json`）。
  - `intelligence.overrides`：用户纠正（确认边 / 拒绝边 / 物料别名合并 / 手动文件物料归属 / 忽略物料 / 取消分支）。
  - `intelligence.deliveries`：发出与确认事件记录（`sentAt`、`recipient`、文件快照 `{ relPath, mtimeMs, size }`、`note`）。
  - `intelligence.plannedMaterials?`：可选的计划物料名列表。
- **实时派生**（每次扫描或文件变动由 Rust 内存秒级重算，**不落盘**）：
  - `MaterialSummary[]`（物料进度表，区分主物料与辅助物料）
  - `EvolutionEdge[]`（演化边，带 `confirmed | inferred | candidate` 可信度与依据）
  - `FolderFoldSummary[]`（演化折叠 `FoldedFileGroup` + 连号图集折叠 `SequenceAtlasGroup`）
  - `DirectoryPairSummary[]`（跨目录关联配对汇总）
  - `StaleAlert[]`（跨会话或发出后修改的需复核告警）

### 2. 核心类型
- `WorkStage`: `'reference' | 'client' | 'design' | '3d' | 'render' | 'proposal' | 'production' | 'order' | 'archive' | 'other'`
- `FolderInferencePolicy`: `'full' | 'passive' | 'ignore'`
  - `full`：参与物料发现、演化链推断、版本折叠与需复核提醒。
  - `passive`：不主动建新物料、不内部乱建边；保留角色标识，允许被动关联已有物料、方案 PDF 版本折叠与连号图集折叠。
  - `ignore`：完全跳过推断，仅作为纯浏览目录。
- `EvolutionKind`: `'version' | 'derive' | 'split' | 'export'`
- `EdgeConfidence`: `'confirmed' | 'inferred' | 'candidate'`

---

## 三、四层自动理解引擎与默认目录规则

| 层级 | 技术手段 | 职责 | 阶段 |
|---|---|---|---|
| **L0 实时事件流** | 复用 `fs_watcher`，内存事件时间轴 | 记录真实 `firstSeenMs` 与会话边界，消除 `mtime` 倒置与同会话 Ctrl+S 误报 | S1 |
| **L1 确定性规则** | Rust 内存规则引擎 | 覆盖命名规则解析、目录自带规则、物料主次、演化链、两级折叠、跨会话复核 | S1 |
| **L2 局部视觉匹配** | 复用 `.filelane/thumbnails/` | 仅针对纯编号无词文件（`01.cdr`、`导出/01`、`xuan`）匹配主物料缩略图 | S6 |
| **L3 轻量本地小模型** | 优先纯文本小模型，按需空闲加载 | 同义物料名归一化建议（如 `门头 ↔ 拱门`）与少数歧义边 | S6 |

### 内置全局自带默认目录规则（可自定义 & 项目内右键局部覆盖）

规则向下继承子目录，深层路径优先覆盖浅层：

| 默认目录名 / 路径 | 自带角色 (`stage`) | 推断策略 (`inference`) | 连号图集折叠 | 实际效果 |
|---|---|---|---|---|
| `0`、`参考`、`素材`、`废稿` | `reference` / `archive` | **`ignore`（不推断）** | 否 | 完全跳过物料/演化/复核推断，纯浏览，自带角色轻标 |
| `资料`、`客户资料` | `client` | **`passive`（不主动推断）** | 否 | 不主动建新物料和内部边；允许匹配已有物料或手动关联 |
| `xuan`、`渲染`、`3D` | `render` / `3d` | **`passive`** | **是** | 不按文件名猜物料，保留角色标识，连号渲染/贴图自动折图集 |
| **`导图`、`导出`** | **`proposal`（审阅方案）** | **`passive`** | **是** | 设计进程中导出图片打包 PDF 给客户审阅的目录；连号图折图集，PDF 按版本折叠，可关联客户审阅/确认记录 |
| `平面设计文件`、`延展画面` | `design` | **`full`** | 否 | 自动发现物料、串版本、折旧版与备份 |
| `制作文件` | `production` | **`full`** | 否 | 自动串起设计→制作链条、拆子物料分支 |
| `下单文件`、`一次下单文件`、`二次下单文件`、`已经下单` | `order` | **`full`** | 否 | 自动串起制作→下单链条（但不凭目录名判定「已发出」，以发出记录为准） |

### L1 规则关键修正（来自华为 739 文件 P0 实测）
1. **备份修正 `t0`**：识别 `Backup_of_*`、`.blend1`/`.blend2`、`~$*`，并用备份更早的 `mtimeMs` 修正主文件 `firstSeenMs`（解决 `601-麦标手卡.cdr` 导出图早于源稿保存的问题）。
2. **物料主次分层**：进入 `production`/`order`、在 `plannedMaterials` 或有跨阶段演化链的为主物料；仅在 `design` 出现且无后续链的为辅助物料（`isAuxiliary: true`）。
3. **演化边硬约束**：压缩包（`.zip/.rar/.7z`）永不做父节点；纯图片永不做设计源稿（`.cdr/.psd/.psb/.ai/.blend`）的父节点。
4. **两级折叠**：演化折叠（同目录备份/旧版/同名导出图折到最新主文件下）+ 连号图集折叠（同目录 ≥5 张连号纯图片折为图集卡）。
5. **跨会话需复核**：发出后自身/上游修改（`mtimeMs > snapshot.mtimeMs` 或 `size != snapshot.size`）触发 `modified_after_delivery`；未发出时上游比下游晚 **>30 分钟** 触发 `upstream_updated`。

---

## 四、三视角合一的交互规范

1. **同一画布三个观看距离**：总览（缩略收拢、原坐标不动）↔ 自由画布（默认开启精简折叠）↔ 聚焦浏览（原地放大为分页文件浏览器，Esc 缩回当前分页所在文件夹）。
2. **精简 `FolderNode`**：去掉常驻 6 视图按钮条、`自动/手动` 药丸和重复「速览」按钮；视图切换、适应大小、旁展、文件夹规则设置全部收敛进右键菜单。
3. **左侧「物料进度」Tab**：主物料 + 可折叠辅助区 + 状态筛选 + 画布透镜筛选 + 双击最新稿系统软件打开。
4. **底部演化链条**：点选文件夹内任意文件即可联动；实线=确认、虚线=推断（一键 ✓/× 与拖拽纠错）。
5. **发出记录弹窗**：唯一显式业务弹窗，记录发工厂/发客户/客户确认快照。

---

## 五、前后端 Cordis 架构边界（遵守 `architecture-guard.test.ts`）

- **Rust 后端**：
  - `core/services.rs`：新增 `IndexSnapshotProvider` trait 与 `IndexSnapshotService`，彻底隔离 `fs_indexer` 与 `project_intelligence`。
  - `plugins/project_intelligence/`：新增独立 Cordis 插件（Cargo feature `plugin-project-intelligence`），含 `parser.rs`、`rules.rs`、`sequence.rs`、`stale.rs`、`mod.rs`。
  - IPC 命令：`intel:analyze-project`、`intel:get-snapshot`、`intel:set-config`、`intel:get-default-rules`、`intel:set-default-rules`；事件：`intel:snapshot-ready`。
- **React 前端**：
  - `feature-stage-workflow`、`feature-file-relation-card` 默认关闭（`defaultEnabled: false`）。
  - 后续 S2 新增 `src/plugins/feature-project-intelligence/` 提供 `projectIntelligence` 服务，不与 `workspace-reactflow` 或 `feature-lineage-tracker` 产生直接插件间 import。

---

## 六、分期实施与验收标准

- **S0**：默认关闭旧插件 + 精简 `FolderNode` + 视图切换入右键菜单。验收：`bun run typecheck && bun run test:web` 全绿。
- **S1**：`IndexSnapshotService` + 双端 domain/protocol + Rust `project_intelligence` 插件 + 单测与 headless kernel 测试。验收：`cargo test` 全绿、`--no-default-features --test zero_plugin_host` 全绿。
- **S2**：前端 `feature-project-intelligence` + 文件夹「只看当前版本」/连号图集折叠 UI + 右键设置文件夹规则。
- **S3**：左侧「物料进度」Tab + 画布透镜筛选 + 双击打开最新稿。
- **S4**：底部演化链条接通自动推断 + 虚线边确认/拒绝 + 文件夹标题关联数。
- **S5**：发出记录弹窗 + 缩略图 3 角标 + 聚焦分页缩回当前目录。
- **S6**：可选智能插件（纯文本物料名归一化 + 无词文件视觉匹配）。
