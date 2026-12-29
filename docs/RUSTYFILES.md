# FileLane 的 RustyFiles 集成

FileLane 直接依赖 [RustyFiles 1.3.5（f64254b）](https://github.com/gelenmedya/rustyfiles/tree/f64254b4266e63ea3f983492613996b239dc37a7/crates) 的 rf-archive，Windows 桌面端还依赖 rf-win 和 rf-core。Cargo.toml 固定提交，Cargo.lock 固定依赖解析结果。上游采用 MIT 许可证，安装包资源包含 RustyFiles-LICENSE.txt。

现行操作与限制见 [文件右键菜单](FILE_CONTEXT_MENU.md)、[系统 QuickLook](SYSTEM_QUICKLOOK.md)、[当前功能](CURRENT_FEATURES.md)。旧 [六阶段 Windows 补全清单](RUSTYFILES-GAPS.md) 仅作历史研究。

## 使用方式

- 将独立本地文件节点拖到具有本地路径的文件夹节点上，可执行磁盘移动。按住 Ctrl 松开鼠标则选择复制，原节点保持原路径；同名冲突按现有文件操作处理。同工作台分区内部的文件卡拖到其他分区时不直接执行磁盘移动，须选择目标和确认复制/移动；拖到空白只创建引用。画布“副本”按钮和复制节点快捷键仍只创建画布副本。
- Ctrl+K 在已索引文件中搜索。输入 `*.png`、`图?.jpg` 或 `海报 ext:psd` 筛选文件名。普通查询优先显示 RustyFiles 文件名匹配，再由 nucleo 补充模糊结果。路径查询保留原有行为。
- 在 Windows 桌面端打开 Ctrl+K，点击「Windows Search · 选择目录」。输入关键词即可查询该目录及子目录中的系统索引，结果上限由现有搜索偏好（默认 100 项）决定。可尝试 `kind:picture` 或 `size:>10MB`。内容索引和筛选语法取决于系统配置及语言。点击「FileLane 索引」可切回原搜索。
- 系统服务不可用或目录不在索引范围内时，界面会提示已回退到该目录的 FileLane 文件名索引。若尚未扫描目录，可先导入并扫描。系统成功返回零条记录时保留空结果。
- 缩略图沿用 FileLane 的视口调度和磁盘缓存。Windows 优先读取 PSD/PSB 合成图、JPEG 和部分相机 RAW 内嵌预览。小尺寸图片可由系统缩略图提供程序生成。RAW、AVIF 的可用性取决于源文件和系统支持。压缩包内图片仍由原有解码路径处理。

## Windows 目录和设计预览

未完成索引或要求包含隐藏项的目录通过 `rf_win::listing::list_dir` 读取直接子项。排序沿用 FileLane 的文件夹优先规则，仅为当前页计算路径 ID。已扫描目录继续使用内存索引。递归扫描使用原有并行遍历器，在进入目录前排除 .lane、.git 和 node_modules。

设计类缩略图与显式内置原生预览依赖 `rf_win::design::preview`，读取设计软件保存的内嵌图片（内置快速预览请求最长边至多 2048 像素版本）；没有内嵌图片时尝试系统缩略图提供程序。**默认 Space 快捷预览已与该机制分离**：浏览和画布中的单选真实文件请求已安装的经典 [系统 QuickLook](SYSTEM_QUICKLOOK.md)。不具备系统服务时只报错，显式大图、虚拟文件和项目库归档预览仍走原内置通道。实际格式支持取决于文件版本、本机提供程序及 QuickLook 插件。

| 设计工具 | 扩展名 |
| --- | --- |
| CorelDRAW、Illustrator 和 EPS | cdr、cdrt、ai、eps、epsf |
| Figma、Sketch、Adobe XD 和 Pixso | fig、sketch、xd、pip、pix |
| Krita、OpenRaster、Paint.NET 和 Procreate | kra、ora、pdn、procreate |
| XMind | xmind |

旧工作区若仍把设计文件标为普通文件，重新扫描目录即可更新索引分类。

## 压缩包、重命名、删除与缩略图缓存淘汰

- 压缩包列表（`archive:list-entries`）优先复用 `rf-archive` 的 `is_supported` / `list`，支持 ZIP、7z、RAR、ISO、TAR、TGZ、TZST、TXZ、TBZ2、CBZ/CBR/CB7/CBT 等 27+ 种扩展名。压缩包内单条目缩略图读取仍保留 `rarchive` 的 `Sink` 流式内存解包，避免落地临时文件。
- 磁盘重命名（`fs:rename-entry`）使用 `rf-core::rename::validate` 校验非法字符、保留设备名、末尾点/空格及长度，再调用 `rf-win::fileops::rename` 执行重命名并拒绝覆盖同名目标（大小写更改除外）。
- 磁盘删除（`fs:delete-entry`）默认移入回收站（`rf-win::fileops::delete(paths, false)`）；永久删除（`permanent: true`）调用 `rf-win::fastdelete::delete_without_shell` 执行并行删除，不弹出阻塞式系统确认窗口。画布的「删除」操作仍仅移除画布节点。
- 缩略图持久化磁盘缓存继续保留 PNG 文件供 `asset://` 加载；启动时在后台线程复用 `rf-core::thumbcache::disk_limit_mb`（默认 512 MB）与 `rf-win::thumb_disk::eviction_victims` 按最久未修改优先淘汰旧文件，直到总量不超过上限的 90%。

## 维护与验证

同盘移动调用 `fileops::rename_no_replace`，仅在 Windows 返回跨设备错误时切换为 `fastcopy::transfer`。磁盘复制直接调用后者。操作在阻塞线程执行，完成后刷新索引和画布。画布撤销不会撤销磁盘操作。Web 端沿用模拟移动，不提供真实本机磁盘复制。开启 [程序管理员模式](APP_ADMIN_STARTUP.md) 后，跨权限拖放可能受 Windows 限制；系统 QuickLook 也只连接符合当前同账户权限条件的服务。

项目固定 Rust 1.100.0。首次构建需联网获取 Git 依赖。rf-win 同时引入文件转换、SFTP 等传递依赖，升级时需复查编译要求和依赖体积。更新提交后执行 `bun run typecheck`、`bun run test:web` 和 `cargo test --locked --manifest-path src-tauri/Cargo.toml`。跨盘用例将系统临时目录中的测试文件移到项目临时目录，两个目录位于不同卷时才会执行跨盘分支。
