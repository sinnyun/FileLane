# FileLane 的 Windows 能力补全清单

> **历史资料（对应原方案/当时阶段，不是现行功能清单）。** 已按 0.1.3 归类至 [历史索引](history/README.md)，原始过程和验收结论保留。旧轨道/泳道已归档；当前实际功能、界面与代码以 [现行文档中心](README.md)、[功能手册](CURRENT_FEATURES.md) 和 [架构索引](ARCHITECTURE_CURRENT.md) 为准。

## 当前实施状态

Windows 桌面端在浏览器命令栏、画布底部提供「文件工具」。窗口打开时固定选区。以下为六阶段实现与边界，后文保留最初的源码调研记录，供追溯选型。

| 阶段 | 使用方式 | 范围 |
| --- | --- | --- |
| 1 | 地址栏输入绝对路径，或选择文件后运行详细属性、文件占用、目录大小 | 最多 12 条目录建议。详细属性最多读取 100 项，含快捷方式定位、媒体和云盘属性。占用查询只读 |
| 2 | 浏览器粘贴、跨栏传输或画布拖放后查看任务面板。打开「中断传输」查看可恢复记录 | 同名普通文件逐项确认，目录冲突跳过。浏览器可重试失败清单。恢复限 fastcopy 已写入日志的中断任务，取消任务不等于回滚，已完成项仍然保留 |
| 3 | 在同一目录选择文件，批量改名使用模板、文本或正则，预览后确认。回收站可按名称筛选并逐项恢复 | 模板默认保留扩展名，可用 {name}、{n:03}、{date}。磁盘变更后更新画布路径和修改中清单。回收站最多列出最近 500 条匹配记录 |
| 4 | 选两个目录或文本文件执行对比，双栏可沿用两侧目录。单目录可查重、查看空间分布，文件可计算 SHA-256、SHA-512 和 CRC32 | 目录递归比较跳过重解析点，最多展示 5000 条差异及一致项。查重排除空文件，不自动删除。文本对比每侧 1 MiB |
| 5 | 文档预览、图片识字、详细属性和自动整理。画布可直接生成 OCR 便签 | Office 提取文字和结构，按纯文本显示。文档 64 MiB，普通文本 2 MiB，图片不超过 4000 万像素且不超过 64 MiB。整理按类型或扩展名移动同目录选中的普通文件，遇冲突停止预览 |
| 6 | Everything 搜索本机索引，项目扫描自动尝试 USN，列表及分栏按 500 项加载更多 | Everything 需单独运行。USN 按应用缓存目录保存路径和元数据，未保存文件内容。快照最多 50 万项，读取上限 128 MiB。目录结构变化、日志失效、不可用或不完整时走原扫描流程 |

源码入口为 [Windows 文件工具](../src-tauri/src/core/file_tools.rs)、[增量扫描](../src-tauri/src/plugins/fs_indexer/incremental.rs)、[工具界面](../src/core/file-tools/FileTools.tsx) 和 [画布同步](../src/core/file-tools/sync.ts)。Windows 集成测试只在临时目录内变更文件，不操作用户的回收站和云盘。

## 原始调研

下表沿用升级前的核对基线（9942fea），当前依赖版本见 [Cargo.toml](../src-tauri/Cargo.toml)。当时核对的是 [rf-win](https://github.com/gelenmedya/rustyfiles/tree/9942fea6037a5a09a09da76aedda4dac9606a868/crates/rf-win/src) 与 [rf-core](https://github.com/gelenmedya/rustyfiles/tree/9942fea6037a5a09a09da76aedda4dac9606a868/crates/rf-core/src)。表中列出当时值得新增的接入点。依据为公开源码和调用点，尚未逐项运行 Windows 实机验证。两项依赖均在 Windows 条件下，其他平台需保留现有实现。

## 已接入的部分

- [文件操作](../src-tauri/src/core/transfer.rs) 已支持同卷无覆盖移动、fastcopy 复制与跨卷移动、单项改名校验、回收及永久删除。
- [宿主](../src-tauri/src/core/host.rs) 和 [系统菜单](../src-tauri/src/core/shell_menu.rs) 已有剪贴板、系统菜单、打开方式等能力。浏览器已有属性入口和常用目录，不必重复添加。
- [现有集成说明](RUSTYFILES.md) 涵盖目录枚举、文件名搜索、Windows Search、设计文件预览和缩略图缓存。压缩包另用 rf-archive。

## 第一批可独立接入

直接复用指已有公开 Rust 函数。FileLane 仍需添加命令、返回类型和界面。表中默认模块来自 rf-win。

| 用户操作 | 可复用接口 | 接入点与验收 |
| --- | --- | --- |
| 地址栏输入半截路径 | complete::completable、complete_dirs | 浏览器地址栏异步返回最多 12 个目录，沿用隐藏项设置。较慢的网络路径结果不能覆盖新输入 |
| 改名、移动或删除失败后查看占用者 | lockers::who_holds、who_holds_within | 明确选择后查询，显示进程名和 PID。目录查询单独触发，查不到时保留原错误，不自动结束程序 |
| 在详情面板查看磁盘占用、文件类型和关联程序 | fileinfo::size_on_disk、type_name、opens_with | 与逻辑大小分列，读取失败显示未知。系统属性菜单继续保留 |
| 查看快捷方式指向 | shortcut::resolve、details | 卡片显示目标，提供定位按钮。断链时保留快捷方式本身，删除操作仍针对链接 |
| 图片预览中提取文字 | ocr::recognize_encoded、recognize | 使用本地 Windows OCR。限制解码尺寸，缺语言包时显示原因，识别结果可复制 |
| 校验选中文件 | hash::compute | 在详情面板按需计算，显示算法和结果。大文件允许取消，文件变更后失效 |
| 显示云盘状态 | syncstatus::read、propcols::is_online_only | 只查可见项，区分仅联机和未知状态。避免为预览、哈希或查重自动下载云端文件 |

## 第二批需要串联现有业务

| 能力 | 上游接口 | FileLane 需要补的部分 |
| --- | --- | --- |
| 多文件传输、进度、取消和冲突处理 | fileops::Tracker、fastcopy::transfer、taskbar_progress::set | 作业 ID、进度事件、逐项结果、重试清单。保留默认不覆盖和禁止移入自身的检查 |
| 中断传输恢复 | fastcopy::set_journal_dir、interrupted、resume、discard | 启动时指定应用私有日志目录，展示可恢复作业。恢复前核对源和目标，只接受后端枚举的作业。仅覆盖引擎实际记录的任务 |
| 批量改名 | rf-core 的 rename::compute、validate、plan | 先预览，再按目录检查重名、互换名、仅大小写变化和临时名碰撞。逐步记录结果，失败时报告已完成步骤 |
| 回收站浏览和恢复 | recycle::list、items_by_keys、restore | 以回收站条目标识区分多次删除的同名文件。在后台 COM 环境运行，恢复后刷新原目录。永久删除不提供恢复 |
| 目录大小和占用分布 | foldersize::folder_size、diskusage、rf-core 的 treemap::squarify | 选中后按需计算，使用进度及取消回调。按目录变更失效，避免每张卡片递归扫描 |
| 内容查重 | duplicates::size_groups、find、unchanged | 从索引构造候选，区分硬链接与独立副本。只输出候选组，操作前重新校验。与同一文件的卡片去重分开处理 |
| 两个目录或版本对比 | rf-core 的 panecompare::compare、content_pairs、treecompare::walk、filediff::diff_lines | 比较完整目录数据，不能只比较已加载页。区分未校验与内容一致，先做只读差异视图 |
| Office 和文本预览 | docs::kind_of、read、encoding::decode_text、rf-core 的 textload::detect_and_decode | docx、xlsx、pptx 等提取结构和文字，无法保留完整排版。限制输出大小，禁用活动内容和外部资源 |
| 自定义资源列 | propcols::describe、read_batch、props::media_props | 按可见窗口批量读取媒体属性。排序时明确未加载值如何处理 |
| 规则整理 | rf-core 的 organize::preview_dest、plan 和 rf-win 的 organize::undo_moves、redo_moves | 先显示源与目标清单，执行复用传输层。保存实际成功项供撤销，撤销前再查冲突 |

## 优先修复的两个断点

1. [BrowserWorkspace.tsx](../src/core/browser-workspace/components/BrowserWorkspace.tsx) 逐项调用复制或移动，只保留最后一条错误。移动任意一项成功就会清理剪切状态，部分失败时用户需要重新选择。先保留失败清单并支持重试，清理系统剪贴板前还要验证序列号未变。[transfer.rs](../src-tauri/src/core/transfer.rs) 已构造 Tracker，当前进度回调为空，尚未向界面暴露取消和冲突选择。
2. [修改中清单（现迁移为手动焦点插件）](../src/plugins/feature-folder-focus/logic/workingFiles.ts) 保存路径、ID 和文件名。批量改名或移动接入前，测试目录刷新后这些字段能否跟随实际成功项更新。覆盖文件夹整体改名、跨目录移动、复制、失败和重启，确保同一个节点中主栏与侧栏不会重复显示，复制品不继承原文件的修改中状态。

## 有条件启用

- Everything 的 everything::available、search、folder_sizes 适合作为可选加速。需要运行 Everything，目录大小还依赖对应索引设置。保留现有搜索回退。
- USN 的 usn::query、changed_folders 适合补扫离线期间变化。需要持久化卷日志标识、游标和目录文件 ID 映射。日志断档、换卷或读取失败时重新扫描，运行中继续用现有 watcher。
- MFT 全盘读取、替换系统文件管理器和系统级注册修改不列入首批。当前项目以用户选定的项目目录为边界，先验证目录级瓶颈。

## 接入约定

沿用 [Rust 协议](../src-tauri/src/shared/protocol.rs)、[宿主注册](../src-tauri/src/core/host.rs)、[前端协议](../src/shared/protocol.ts) 和 [桥接服务](../src/core/services/bridge.service.ts)。阻塞调用离开 UI 线程，按模块要求初始化 COM。将上游结果转成 FileLane 自己的类型和中文错误，区分无结果、不可用、取消和失败。新增命令同时验证桌面端和浏览器回退行为。
