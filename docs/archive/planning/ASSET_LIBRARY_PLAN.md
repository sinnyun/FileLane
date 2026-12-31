# FileLane 统一资产库（索引式 + 托管拷贝式）架构与实施规划

> 本文档面向后续实施会话，定义在 FileLane 现有双端对称 Cordis 微内核之上，将「全局档案」升级为类 Eagle 的**统一资产库框架**的数据契约、数据库设计、插件扩展点、性能优化要求与分阶段交付路径。

---

## 1. 目标与核心定位

1. **统一大框架**：建立统一的资产库（Asset Vault）框架。原有拷贝式「全局档案」不再独立割裂，而是作为库内的一种特殊存储形态（`storageMode: 'managed'`）；其余素材采用**索引式**（`storageMode: 'indexed'`），文件留在原路径不搬移。
2. **轻量多库切换**：一库一目录（包含该库的数据库、缩略图缓存与可选拷贝区），支持通过切换文件夹与对应数据库完成多库切换，不做跨库联合查询或复杂同步。
3. **全文件支持 + 插件化媒体能力**：
   - 资产库不限制文件类型，**任意文件**均可入库、分类、打标签、检索和拖出。
   - **有缩略图显示缩略图，无缩略图显示文件图标**（统一使用 `@shared/icons` 的 Kubai 图标，兼容 4 种图标主题）。
   - 具体格式的缩略图生成、元数据提取、视频播放、音频播放、3D 模型查看等能力全部通过**双端 Cordis 插件扩展点**外置，后续按需加插件即可生效。

### 必须遵守的仓库硬约束
- **外壳与布局**：复用 `WorkspaceFrame`、`WorkspaceScope`、`RailToggle`、共享 `FloatingPanel`，不复制外壳、分隔条或弹窗宿主（见 [workspace-architecture.md](../../workspace-architecture.md)）。
- **插件隔离**：`src/core` 与 `src/shared` 不导入插件；插件之间禁止直接 `import`，跨插件协作仅通过 Cordis 服务与事件（守卫见 `src/core/__tests__/architecture-guard.test.ts`）。
- **IPC 对齐**：所有命令经唯一 `ipc_invoke` / `BridgeRegistry`，事件经 `ipc:push`，双端协议定义在 `src/shared/protocol.ts` 与 `src-tauri/src/shared/protocol.rs`。
- **图标规范**：仅从 `@shared/icons` 按名导入，不引入其它图标包、手绘控件 SVG 或 emoji 图标。

---

## 2. 统一数据类型扩展（基于现有模型向后兼容演进）

**原则**：不新造与现有系统割裂的资产模型，直接扩展 [src/shared/domain.ts](../../../src/shared/domain.ts) 与 [src-tauri/src/shared/domain.rs](../../../src-tauri/src/shared/domain.rs) 中现有的 `PublicArchive*` 统一类型（可导出语义别名 `AssetEntry = PublicArchiveEntry`、`AssetVaultStore = PublicArchiveStoreFile`），并沿用 `WorkspaceDocument.extensions` 的命名空间扩展槽模式。

### 2.1 类型增量定义（TS / Rust 严格一一对齐）

```ts
export type AssetStorageMode = 'managed' | 'indexed';
export type AssetSourceKind = 'managed' | 'watch_folder' | 'pinned';
export type AssetOnlineStatus = 'online' | 'offline' | 'missing';
export type AssetThumbState = 'none' | 'pending' | 'ready' | 'failed';

export interface AssetDiskIdentity {
  volumeSerial?: string;        // 卷序列号，用于识别移动硬盘/NAS 离线态
  fileId?: string;              // NTFS File ID，用于 USN 离线改名/移动自愈
  fastHash?: string;            // size + 头/中/尾抽样哈希，用于跨盘/NAS 重连
  status?: AssetOnlineStatus;   // 缺省视为 'online'
}

export interface AssetDominantColor {
  hex: string;
  lab: [number, number, number]; // OKLab 坐标
  bucket: number;                // 量化色桶 ID（SQLite 粗筛用）
  weight: number;                // 占比 0..1
}

export interface AssetSourceRoot {
  id: string;
  mode: AssetStorageMode;
  kind: AssetSourceKind;
  name: string;
  rootPath: string | null;       // managed 模式为 null（指向库目录 files/）
  volumeSerial?: string;
  watchEnabled?: boolean;
}

export interface VirtualFolder {
  id: string;
  parentId: string | null;
  name: string;
  order: number;
}

export interface SmartFolder {
  id: string;
  name: string;
  filter: Record<string, unknown>; // 结构化筛选条件 JSON
}
```

#### 对现有 3 个核心类型的向后兼容扩展
1. **`PublicArchiveFileMeta` 新增可选字段**：
   - `widthPx?: number`、`heightPx?: number`、`aspectRatio?: number`（仅读文件头速取，供虚拟瀑布流无抖动占位）
   - `durationMs?: number`（音视频插件写入）
   - `thumbState?: AssetThumbState`、`thumbKey?: string`、`thumbProviderVer?: string`
2. **`PublicArchiveEntry` 新增可选字段**：
   - `storageMode?: AssetStorageMode`（**缺省视为 `'managed'`**，100% 兼容现有 v1/v2 `public-archive.json`）
   - `sourceId?: string`（关联 `AssetSourceRoot.id`）
   - `folderIds?: string[]`（Eagle 式多对多虚拟目录，与旧 `category`/`collection` 并存兼容）
   - `rating?: number`（0–5）、`sourceUrl?: string`
   - `dominantColors?: AssetDominantColor[]`（区别于手工创建的 `paletteColors` 配色方案）
   - `diskIdentity?: AssetDiskIdentity`
   - `extensions?: Record<string, unknown>`（按 `pluginId` 命名的插件专属元数据，未知键保存时原样保留）
3. **`PublicArchiveStoreFile` 新增可选字段（`version: 3`，继续兼容读 `1 | 2`）**：
   - `vaultId?: string`、`vaultName?: string`
   - `sources?: AssetSourceRoot[]`、`virtualFolders?: VirtualFolder[]`、`smartFolders?: SmartFolder[]`
   - `extensions?: Record<string, unknown>`

### 2.2 现有功能兼容性边界
- 现有 `PublicArchiveService`（`src/shared/publicArchive.ts`）、悬浮面板 `PublicArchivePanel`、`archive:collect` 事件、工作室模板建项（`feature-project-scaffold`）和 CDR 模板/配色功能继续基于同一套类型工作；快捷收录默认进入当前激活库的 `managed` 源（拷贝式）。
- 索引式条目（`storageMode === 'indexed'`）移出资产库时**默认只删索引记录，绝不删除磁盘原文件**；删除真实文件必须显式走独立危险确认动作。

---

## 3. 数据库与多库存储设计（SQLite 同构持久化）

### 3.1 库目录结构与多库切换
每个库是一个独立可移植目录，应用配置目录仅维护一份轻量 `asset-vaults.json`（记录已添加的库目录列表与 `activeVaultId`）：

```text
<VaultDir>/
├── vault.json            # 轻量库标识（vaultId、vaultName、version）
├── vault.db              # SQLite (WAL + FTS5)：统一类型的索引化存储
├── .thumbs/              # 分桶 WebP 缩略图缓存（aa/bb/<hash>.webp）
└── files/                # 【managed 拷贝区】沿用原全局档案目录名，存相对路径副本
```

- **切换库流程**：后端原子切换 `ActiveVaultSession`（停止旧库 watcher → 关闭旧 DB 连接 → 打开新库 `vault.db` → 挂载新库 `watch_folder` watcher → 触发增量自愈），前端重置视口缓存并重新拉取。
- **旧库无缝升级**：打开仅含旧 `public-archive.json`（v1/v2）的目录时，自动按统一类型导入生成 `vault.db`（原 `files/` 映射为默认 `managed` 源，保留原 `public-archive.json` 为只读备份）。

### 3.2 SQLite 表设计（与统一类型同构）
使用 `rusqlite`（`bundled` + `fts5`），开启 `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;`。

采用 **“高频检索列 + 保真扩展 JSON 列”** 混合映射，保证查询性能且不丢失任何统一类型字段：

| 表名 | 映射来源 | 核心列与索引说明 |
| --- | --- | --- |
| `vault_meta` | `PublicArchiveStoreFile` 顶层 | `key TEXT PRIMARY KEY, value_json TEXT`（存 `vaultId/vaultName/groups/tags/extensions/updatedAt`） |
| `sources` | `AssetSourceRoot` | `id PK, mode, kind, name, root_path, volume_serial, watch_enabled` |
| `virtual_folders` | `VirtualFolder` | `id PK, parent_id, name, sort_order` |
| `smart_folders` | `SmartFolder` | `id PK, name, filter_json` |
| `entries` | `PublicArchiveEntry` | **检索列**：`id PK, source_id, storage_mode, kind, title, category, collection, collection_path, source_path, ext, is_directory, size_bytes, mtime_ms, width_px, height_px, aspect_ratio, duration_ms, thumb_state, thumb_key, thumb_provider_ver, rating, status, volume_serial, file_id, fast_hash, created_at, updated_at`；**保真列**：`note, source_url, origin_project, file_meta_extra_json, template_slots_json, template_scanned_at, palette_colors_json, dominant_colors_json, extensions_json` |
| `entry_tags` | `entry.tags[]` | `(entry_id, tag) PK` + `INDEX(tag)` |
| `entry_folders` | `entry.folderIds[]` | `(entry_id, folder_id) PK` + `INDEX(folder_id)` |
| `entry_colors` | `entry.dominantColors[]` | `(entry_id, bucket, l, a, b, weight)` + `INDEX(bucket)` |
| `entries_fts` | 全文检索 | `FTS5(entry_id UNINDEXED, title, path_tokens, tags_text, note, ext_text)` |

推荐联合索引：`(source_id, status)`、`(storage_mode, ext)`、`(volume_serial, file_id)`、`(size_bytes, fast_hash)`、`(thumb_state, ext)`。

### 3.3 索引式四级防断链机制
1. **在线监控**：对 `watch_enabled = true` 的 `watch_folder` 复用 `fs_watcher`（300ms 防抖），Rename/Move 事件原地更新 `entries.source_path`。
2. **离线自愈（Windows NTFS）**：复用 [fs_indexer/incremental.rs](../../../src-tauri/src/plugins/fs_indexer/incremental.rs) 中的 `rf_win::usn`，启动/切库时回放 USN Journal，按 `(volume_serial, file_id)` 毫秒级重映射移动或改名的文件，所有标签/虚拟目录/扩展元数据零丢失。
3. **跨盘 / NAS 重连**：后台低优计算 `fast_hash`（`size` + 头/中/尾各 4KB `blake3` 或 `sha2`），检测到 `missing` 条目与新发现文件同 `(size_bytes, fast_hash)` 时提示或自动 Re-link（绝不靠文件名盲猜）。
4. **离线卷保护**：对比当前挂载卷序列号，未挂载卷下条目置 `status = 'offline'`，保留缩略图、标签、颜色可继续浏览检索，重新接入自动恢复 `online`。

---

## 4. 全文件支持与双端插件扩展点

### 4.1 后端注册中心（`src-tauri/src/core/services.rs`）
仿照现有 `ArchiveStreamService` / `TraceDrawService` 模式，在 `core` 提供 `AssetMediaRegistry` 服务：

```rust
pub enum ThumbCostTier { Fast, Heavy }

pub trait AssetThumbProvider: Send + Sync + 'static {
    fn id(&self) -> &'static str;
    fn version(&self) -> &'static str;
    fn priority(&self) -> i32;
    fn cost_tier(&self) -> ThumbCostTier;
    fn supports_ext(&self, ext_lower: &str) -> bool;
    fn generate(&self, path: &Path, max_dim: u32) -> Result<RawThumbOutput, String>;
}

pub trait AssetMetaExtractor: Send + Sync + 'static {
    fn plugin_id(&self) -> &'static str;
    fn schema_version(&self) -> u32;
    fn supports_ext(&self, ext_lower: &str) -> bool;
    fn extract(&self, path: &Path) -> Result<ExtractedMetaPatch, String>;
}
```

- **框架统一后处理**：插件只负责产出原始图像帧/像素和宽高；缩放（`fast_image_resize` SIMD）、WebP 编码（保留 Alpha）、`.thumbs/aa/bb/` 分桶落盘、以及从 64×64 缩略图计算 OKLab 主色板全部由框架统一完成。
- **一期内置提供器**：包装现有 [preview.rs](../../../src-tauri/src/core/preview.rs) 作为 `builtin-raster-design` 提供器（覆盖常见位图、PSD/PSB、RAW、PDF 及现有设计格式）。视频（ffmpeg）、3D、字体等留待后续独立插件注册。
- **格式能力对齐**：扩展名能力规则延续 [media-formats.ts](../../../src/core/file-browser/logic/media-formats.ts) 的 `thumbEligible` / `heavy` / `alpha` / `streamable` 约定，并允许插件动态补充扩展名声明。

### 4.2 前端注册中心（`src/core/services/assetMedia.service.ts`）
在前端 `core` 挂载 `ctx.assetMedia` 服务，未来插件在 `apply(ctx)` 中用 `ctx.effect(...)` 注册并自动随启停清理：

- `registerAssetViewer({ id, priority, slots: ('inspector' | 'lightbox')[], match(entry), component })`
  - 统一驱动**右侧检查器顶部预览区**与**双击/空格内置全屏查看器（Lightbox）**。
  - 未命中任何插件时，自动回退为 Kubai 大图标 + 文件基础属性 + 调用系统 QuickLook / 默认程序入口。
- `registerCardOverlay({ id, priority, match(summary), render(summary) })`
  - 在虚拟卡片上叠加轻量角标/悬停控件（如视频时长、音频播放键、3D 标记）。
  - **硬性约束**：卡片叠层只消费窗口批量查询下发的摘要字段，**禁止在单张卡片挂载时发起独立 IPC**。
- `registerInspectorSection({ id, order, match(entry), component })`
  - 读取 `entry.extensions[pluginId]` 在检查器渲染专属属性区。
- **无缩略图图标兜底**：按 `media-formats.ts` 分类映射到 `@shared/icons` Kubai 图标 + 清晰扩展名徽章（如 `MP4` / `BLEND` / `TTF` / `ZIP`），无缩略图时视觉统一整洁。

---

## 5. 全链路性能优化规范（面向 10 万+ 全文件）

1. **三阶段异步入库流水线（秒添加、不卡 UI）**
   - **Stage 1（秒级可用）**：`ignore` 并行扫描 + stat + `file_id` + `imagesize` 仅读文件头宽高 + 查 `AssetMediaRegistry` 预判 `thumb_state`（无提供器或 `thumbEligible == false` 直接写 `'none'`）→ 每 1000 条单事务批量写入 SQLite → 前端立即渲染占位布局。
   - **Stage 2（视口优先出图）**：仅视口内 `thumb_state == 'pending'` 条目进入 LIFO 优先级队列。
   - **Stage 3（空闲静默增强）**：`THREAD_MODE_BACKGROUND_BEGIN` 低优后台线程补算 `fast_hash`、复用已解码 64×64 缩略图计算 OKLab 主色板（**严禁二次解码原图**）、执行 `AssetMetaExtractor`。
2. **缩略图双池隔离 + 协议直出 + 新插件增量补刷**
   - **编码**：缓存升级为 **WebP（Q80–85，支持 Alpha）** + `fast_image_resize` SIMD 缩放，体积比当前 PNG 缩小 5–10 倍。
   - **传输**：通过 Tauri Custom Protocol `thumb://localhost/<vault_id>/<entry_id>?w=320&v=<rev>` 直出字节流，响应头加 `Cache-Control: public, max-age=31536000, immutable`。卡片滚出卸载时 WebView 自动中止请求，后端同步取消未启动任务。
   - **隔离**：`Fast` 池（如 4 线程）与 `Heavy` 池（1–2 线程 + 单任务超时熔断）隔离，防止视频/3D/超大 PSD 堵死普通图片。
   - **短路与补刷**：`thumb_state == 'none'` 零请求直出图标；新装插件启动时按 `thumb_provider_ver` 仅将对应扩展名的 `none/failed` 条目重置为 `pending`，不触发全库重扫。
3. **后端全权筛选 + 双层数据拉取**
   - 所有筛选（来源、虚拟目录、标签 AND/OR/NOT、格式、颜色色桶 + OKLab Delta-E 精排、宽高比、评分、FTS5 关键词）、排序、左栏计数全部在 Rust + SQLite 执行。
   - 筛选变更返回两层数据：
     1. **紧凑骨架**（`vault:query-layout`）：总数 + 紧凑列表 `(id, aspectRatio, thumbState, isDir)`（5 万条约几百 KB），前端瞬时算完整个滚动高度与坐标；
     2. **视口窗口详情**（`vault:fetch-window`）：仅按当前可见索引区间（如 100 条）批量拉取完整 `PublicArchiveEntry`（含卡片角标摘要）。
4. **纯数学虚拟滚动（替换 `FileBrowserView` 的 `limit += 180`）**
   - 网格 / 列表 / 详情：复用并增强现有 [VirtualScrollGrid.tsx](../../../src/shared/VirtualScrollGrid.tsx)。
   - 瀑布流（Masonry）/ 等高流（Justified）：在 `src/shared/` 新增零依赖 `VirtualMasonryGrid.tsx`，有图按 `aspectRatio`、无图按固定图标卡比例（如 `4:3`）计算 `(x, y, w, h)`，通过 `y` 二分查找，**DOM 恒定维持 60–120 个节点**；拖动缩放滑块时锁定视口锚点元素保持滚动位置不跳动。

---

## 6. 建议的新增 IPC 命令（增量扩展，兼容原有 `public-archive:*`）

保留现有 `public-archive:*` 命令作为向后兼容门面（底层委托给当前激活库的 `managed` 源），同时新增资产库能力命令（命名空间 `asset-vault:*`）：

- **库管理**：`asset-vault:list`、`asset-vault:create-or-open`、`asset-vault:switch`、`asset-vault:remove-from-list`
- **索引源管理**：`asset-vault:add-source`（订阅目录 / 散落文件）、`asset-vault:remove-source`、`asset-vault:rescan-source`
- **高频查询**：`asset-vault:query-layout`（返回紧凑骨架 + 侧栏统计）、`asset-vault:fetch-window`（按 ID 批拉条目）、`asset-vault:get-facets`（来源/虚拟目录/标签/格式/状态计数）
- **整理与编辑**：`asset-vault:batch-mutate`（批量移动虚拟目录、增删标签、改评分/备注/分类）、`asset-vault:manage-folders`、`asset-vault:manage-smart-folders`、`asset-vault:relink-missing`
- **服务端推送事件（`ipc:push`）**：`asset-vault:scan-progress`、`asset-vault:entries-changed`、`asset-vault:vault-switched`

---

## 7. 分阶段实施路线（供新会话直接按切片推进）

### Phase 1：统一类型 + SQLite 同构引擎 + 轻量多库（后端底座）
- **改动位置**：`src-tauri/Cargo.toml`（引入 `rusqlite`、`imagesize`、`fast_image_resize`、`webp`/编码器）、`src/shared/domain.ts`、`src-tauri/src/shared/domain.rs`、`src/shared/protocol.ts`、`src-tauri/src/shared/protocol.rs`、`src-tauri/src/plugins/asset_vault/`（按 Cargo feature 门控）。
- **交付**：统一类型扩展、SQLite Schema 与 WAL/FTS5、旧 `public-archive.json` 自动导入、多库切换、`public-archive:*` 兼容代理、Rust 单元测试覆盖旧版导入与并发读写。

### Phase 2：索引源流水线 + 虚拟瀑布流 + `thumb://` 协议 + 主界面整合
- **改动位置**：`src-tauri/src/lib.rs`（注册 `thumb://` Custom Protocol）、`src-tauri/src/plugins/asset_vault/`（Stage 1/2 流水线 + 双池 WebP 缩略图）、`src/shared/VirtualMasonryGrid.tsx`、升级 `feature-public-archive` 工作空间为统一资产库视图（复用 `WorkspaceFrame`）。
- **交付**：支持添加索引目录/散落文件 + 原托管拷贝区并存；三栏 Eagle 布局（库切换 + 来源/虚拟目录/标签 + 顶部筛选 + 虚拟瀑布流/等高/网格/列表 + 右栏检查器）；10 万条模拟数据压测滚动 60fps、无缩略图文件零请求显 Kubai 图标。

### Phase 3：双端插件扩展点 + 默认查看器
- **改动位置**：`src-tauri/src/core/services.rs`（`AssetMediaRegistry`）、`src/core/services/assetMedia.service.ts`、内置基础图片/设计缩略图与默认 Lightbox 查看器。
- **交付**：证明在不修改资产库核心代码的前提下，外部插件可独立注册新格式缩略图生成、卡片角标、检查器属性区与全屏查看器（补插件热插拔自动化测试）。

### Phase 4：防断链自愈 + 以图搜色 + 智能文件夹
- **改动位置**：`asset_vault` 接入 `rf_win::usn` 增量自愈与 `fast_hash` 重连、离线卷检测、Stage 3 64×64 OKLab 主色板提取、前端颜色筛选器与智能文件夹编辑器、与项目画布的双向引用联动。
- **交付**：覆盖“软件关闭后外部改名/移动自动恢复标签”、“硬盘断开离线浏览”、“10 万条颜色筛选 < 10ms”专项回归测试。

---

## 8. 每次切片完成后的强制验证命令

```powershell
# 架构与插件边界守卫（必跑）
bun run guard:plugins

# TypeScript 类型检查
bun run typecheck

# 前端与后端测试
bun run test:web
bun run test:backend
```

涉及布局、工作空间切换或图标时，额外人工核验「浏览 / 项目 / 项目库 / 资产库」四个工作空间以及「设置 → 外观」4 种 Kubai 图标风格切换。
