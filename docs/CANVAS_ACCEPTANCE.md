# 画布改造验收记录

> **历史资料（对应原方案/当时阶段，不是现行功能清单）。** 已按 0.1.3 归类至 [历史索引](history/README.md)，原始过程和验收结论保留。旧轨道/泳道已归档；当前实际功能、界面与代码以 [现行文档中心](README.md)、[功能手册](CURRENT_FEATURES.md) 和 [架构索引](ARCHITECTURE_CURRENT.md) 为准。

## 范围与方法

依据 [总体方案](CANVAS_REDESIGN_PLAN.md) 的 P0–P5 和 T01–T14 核验。自动化测试使用模拟项目和临时目录。原生桌面使用独立标识 `dev.filelane.acceptance` 的调试构建及临时样本。未操作用户真实项目。桌面构建早于最后一轮代码调整，后续改动以自动化回归验证。

## 验收场景

| 编号 | 结果与依据 | 边界 |
|---|---|---|
| T01 | 自动化通过。object-graph、canvas-file-drag 测试覆盖同路径多实例映射、选中实例及引用撤销。 | 未在桌面逐一验证未上画布 PDF 定位。 |
| T02 | 自动化通过。project-intelligence 的同文件对多类型裁决测试覆盖分别确认和拒绝。 | 重扫场景依赖现有后端规则回归。 |
| T03 | 自动化通过。project-intelligence 折叠组、版本及图集测试覆盖组成员与展开，fileGroups 共用查询。 | 复杂重叠角色的视觉表现仍需桌面观察。 |
| T04 | 自动化通过。node-lock-and-drag、file-tools 覆盖目录卡工作文件和改名、移出。 | 桌面独立宽度未逐项测量。 |
| T05 | 隔离桌面验证右键浏览文件夹、固定到右侧和引用入口。quick-peek-acceptance 覆盖失败重试、进入子目录、选择文件与停靠切换不重新读取。 | 深层滚动恢复与加载失败重试尚未完整桌面实测。 |
| T06 | 隔离桌面验证 +引用只创建画布卡，样本文件数量不变。plugins_pipeline 的磁盘传输测试覆盖复制、移动与冲突。 | 临时对照的完整桌面拖放未测。 |
| T07 | history、flow-assist、lineage-and-containers、auto-layout 测试覆盖事务撤销、端口校验和旧泳道项目兼容。 | 多选与端口反转组合主要依赖自动化。 |
| T08 | history、project-intelligence、canvas-acceptance-regression 覆盖配置修改、撤销及新 kernel 回读人工裁决和归属。 | 桌面重启后的完整重扫仍待实机复核。 |
| T09 | host 工作区回读及冲突测试通过。history 覆盖不支持版本拒绝。 | Windows 原生只读临时文件保存失败且原文不变已验证。断电模拟未实施。 |
| T10 | 临时 1,393 条目扫描、分页、搜索、缩略图基准通过。lod-scheduler 的 10,000 节点调度测试覆盖按需加载。 | 缺旧版同机基线，未测桌面拖动帧率与内存。 |
| T11 | kernel-and-state 覆盖零插件启动、关闭插件和文档回读，architecture-guard 覆盖依赖边界。 | 隐藏主工具栏后的所有交互组合尚未桌面复核。 |
| T12 | material-details、canvas-acceptance-regression 覆盖独立固定、筛选、按项目和视图恢复排序偏好、追加、移除单项归属与撤销。 | 跨窗口交互未桌面实测。 |
| T13 | object-graph 测试覆盖两稿、一导出件、两条路径和两次交付的去重统计。 | 仅当前使用关系与已确认导出参与追溯。 |
| T14 | canvas-acceptance-regression 覆盖改名后撤销重做，file-identity 测试覆盖替换和缺失标记。 | Windows 创建时间方案曾在同名重建时失败。改用文件 ID 后，原生重命名、复制和同名重建回归通过。 |

## 最终回归

- 全仓 lint、TypeScript 检查、前端生产构建通过。
- 前端 246 项通过，后端 84 项通过，4 项手动测试默认跳过。
- 临时样本上的原生只读与文件身份测试通过。
- 原生桌面人工操作仅覆盖临时项目的打开、展开、速览固定和引用入口。完整桌面交互与断电恢复仍未验证。

## 复现与性能

- `bun run lint`
- `bun run typecheck`
- `bun run test:web`
- `bun run test:backend`
- `bun run build`
- `cargo test --manifest-path src-tauri/Cargo.toml --test zero_plugin_host host_file_identities_distinguish_rename_copy_and_replacement`
- `FILELANE_BENCH_DIR` 指向临时样本后运行 `cargo test --manifest-path src-tauri/Cargo.toml --test plugins_pipeline bench_real_folder_pipeline -- --ignored --nocapture`。

本机临时样本包含 1,200 个文本文件、191 个 PNG 和两个目录。扫描 23.17 ms，分页 0.474 ms，搜索 1.042 ms，16 张缩略图冷缓存 411.39 ms，热缓存 0.72 ms。数据来自单次调试构建运行，耗时会随机器和缓存变化。

## 隔离浏览器性能对照

使用同机无界面 Chromium、同一 1,200 张便签卡样本、1280 × 840 视口和开发服务器。基线取 `git archive HEAD`，复用同一套依赖。两边都只挂载视口附近的 12 张卡。计时从页面导航到首张卡可见，拖动使用 30 步鼠标输入。堆大小来自 Chromium DevTools 的垃圾回收后 JS 堆数据。

| 指标 | HEAD | 当前版本 |
|---|---:|---:|
| 首屏可见 | 1,698 ms | 1,740 ms |
| 拖动期间平均帧间隔 | 80.99 ms | 85.73 ms |
| 拖动后回收的 JS 堆 | 64,053,380 B | 65,085,228 B |
| 手动保存到网页项目缓存 | 86.17 ms | 114.62 ms |

以上为一次热服务器测量，包含自动化输入开销。两版均出现较长的帧间隔，当前版本保存耗时较高，建议在原生 WebView2 中继续采集多轮数据。此测试使用浏览器模拟项目缓存，未测原生文件保存耗时或进程总内存。
