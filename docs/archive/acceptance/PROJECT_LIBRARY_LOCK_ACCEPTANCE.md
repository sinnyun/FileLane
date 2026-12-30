# 项目库归档防删锁与管理员请求：定向验收

验收时间：2026-12-29 晚（Windows 本机）。工作树基于 Git HEAD 3022444。只测试新建的临时 NTFS 项目库；未触碰个人/华为同步实际项目、未变更 UAC 或系统权限配置、未执行全量测试、未提交或推送 Git。

## 验收结果

| 层次 | 结果 |
| --- | --- |
| TypeScript 类型检查 | 通过 |
| 项目库前端测试 | 20/20 通过；包含批量拒绝/部分完成、旧提示替换、真实工作流事件和任务终态 |
| Rust 定向检测 | 23/23 通过（防删锁与导出 12、归档路径 4、Cloud 标签 1、路径预检 2、项目扫描 2、归档清单 2） |
| Windows PowerShell 5.1 | 语法解析通过；7 类内存 RawAcl 合成规则通过；没有执行实盘恢复脚本 |
| 真实 Windows 管理员助手 | 1/1 通过，12 个全新 Unicode 项目通过 ShellExecute runas 实际上锁并核验；随后直接原生 ACL 入口解锁清理 |
| 真实 Windows Tauri 界面 | 通过。独立应用身份、数据目录、WebView2 配置、随机端口；用户正常实例未参与。空库、真实上锁、真实解锁、对应 UI 和清单状态、原始文件哈希不变 |

最后一轮后端普通防删锁回归 12/12，离线助手重新构建后测试的 SHA-256 为 AB055A1368BD6AB83E7637EFA1F79A9D5175EA103AA537383B4B2CB90D0960A0（20:09:58 的 debug 构建；之后的私有 Tauri dev 编译不等同于此二进制）。助手测试过程记录：Admin helper progress: [(0, 0)]。12 项操作本身快于 1 秒的轮询间隔；只观测到真实初始回调和最终核验，未观测到较慢设备的中途索引回调。等待期间文字/进度与失败终态另由前端事件定向测试验证；不能宣称所有同步盘速度与中途进度都已经实测。

真实 UI 合成路径检查保存在本项目 scripts/test-project-library-lock-isolated.py。截图：

- [空库警告](project-library-lock-evidence/01-empty-warning.png)
- [1 个合成项目实际锁定](project-library-lock-evidence/02-library-locked.png)
- [实际解锁并清除锁定标记](project-library-lock-evidence/03-library-unlocked.png)

临时 UI 测试目录和真实助手 fixture 均已清理。所有截图只含合成项目。UI 这轮直接使用普通可写 NTFS，不人为创建必须提权的项目或声称 UI 本身弹出了系统 UAC；提权链路由单独 Windows helper 实测。

## 主要验收覆盖

- 空库不误报全部成功；一个项目完成、另外一个失败时，只记录真实已核验项目，失败不被吞掉。
- 本机实际 ACL 读回判断目录与全部分卷一致、部分锁定/状态未知，不把未知当成已解锁。
- 模拟 Windows 真实清单替换的共享拒绝（文件被占用导致不能取代），已核验 ACL 与元数据保存失败分别报告；不冒充真实 Huawei/远端供应商。
- 真 NTFS 锁禁止删除/写入/重命名归档并保留读取；普通文件仍可编辑。历史 FileLane 精确规则识别，其他独立 deny 条目保留；冲突/重叠拒绝规则不删除。并发归档写入中的项目不被整库操作抢占。
- 路径核验只接受允许的本地/网络名称和明确识别的云占位标签（包含 Huawei 场景的 CLOUD_6 / 0x9000601a）；连接点、未确认重解析点、设备/流路径、归档逃逸或未经核验祖先不操作。
- 临时路径的 Windows 8.3 别名，例如 ADMINI~1，上轮首测触发误拒绝。保留祖先和写句柄核验后补充长名比对，原失败 6 条均回归通过。
- 独立恢复脚本精确规则、无关/继承/混合/重复/通用掩码/目录规则使用纯内存自测，详见 ARCHIVE_LOCK_RECOVERY.md。没有对实际用户库执行脚本。

## 未来维护复测

从 FileLane 项目根目录打开 PowerShell：

~~~powershell
bun run typecheck
bun run test:web src/plugins/workspace-library/library.test.tsx
~~~

只运行此次相关 Rust 子模块（离线且串行）：

~~~powershell
$filters = @(
  'project_library::archive::lock::',
  'project_library::archive::lock_paths::',
  'core::fs_walk::library_accepts_cloud_placeholders_but_not_redirects',
  'core::fs_walk::preference_tests::library_',
  'project_library::scan::tests::lock_scan_separates_unverifiable_candidates_from_excluded_redirects',
  'project_library::scan::tests::indexes_only_projects_and_visible_files',
  'project_library::archive::catalog::tests::'
)
foreach ($f in $filters) {
  cargo test --offline --manifest-path src-tauri/Cargo.toml --lib $f -- --test-threads=1
  if ($LASTEXITCODE -ne 0) { throw "Failed: $f" }
}
~~~

上面的 Rust 普通回归默认跳过真的管理员入口。需要验证真实 Windows 提权时，确认没有任何正常 FileLane 或其他 Rust 构建进程，再执行以下步骤，只涉及测试自己创建的临时项目：

~~~powershell
cargo build --offline --manifest-path src-tauri/Cargo.toml --bin filelane
cargo test --offline --manifest-path src-tauri/Cargo.toml --lib plugins::project_library::archive::lock::tests::elevated_batch_smoke -- --ignored --exact --nocapture --test-threads=1
~~~

该测试会正常请求 Windows 的管理员授权。如果系统要求交互确认，必须由使用者亲自判断，不能用自动化批准、改变 UAC 策略或用真实项目库作测试。此台电脑的实际管理员授权配置没有交互确认提示，测试未修改配置。

复测真实界面：

~~~powershell
python scripts/test-project-library-lock-isolated.py
~~~

依赖现有私有启动器、Bun/Cargo、Python playwright 和 psutil。已有正常 FileLane 或 Cargo 正在运行时会跳过，不重启用户进程。测试将新建合成源文件、通过真实项目库 UI 扫描/上锁/解锁、验证文件内容，成功后保存 3 张截图并仅清理该次唯一临时路径；失败时保留私有证据目录供排查。

## 本次相关的源码与测试文件

后端：

- src-tauri/Cargo.toml
- src-tauri/src/core/fs_walk.rs（共享模块，已有其他工作区需求的改动，提交时必须逐 hunk 区分）
- src-tauri/src/plugins/project_library/archive/lock.rs
- src-tauri/src/plugins/project_library/archive/lock_acl.rs
- src-tauri/src/plugins/project_library/archive/lock_paths.rs
- src-tauri/src/plugins/project_library/archive/catalog.rs
- src-tauri/src/plugins/project_library/archive/mod.rs
- src-tauri/src/plugins/project_library/archive/unlock_export.rs
- src-tauri/src/plugins/project_library/archive/unlock_export.ps1
- src-tauri/src/plugins/project_library/scan.rs

前端：

- src/plugins/workspace-library/components/ArchivePanel.tsx
- src/plugins/workspace-library/components/LibraryWorkspace.tsx
- src/plugins/workspace-library/components/WorkflowProgressPanel.tsx
- src/plugins/workspace-library/logic/lockEvidence.ts
- src/plugins/workspace-library/types.ts
- src/plugins/workspace-library/library.test.tsx

验收/恢复文档与证据：

- docs/ARCHIVE_LOCK_RECOVERY.md
- docs/PROJECT_LIBRARY_LOCK_ACCEPTANCE.md（本文）
- docs/project-library-lock-evidence/ （3 张）
- scripts/test-project-library-lock-isolated.py

项目已有与本次无关的浏览器、缩略图、主题、其它插件等未提交改动，特别是共享 fs_walk.rs 里有其它目录过滤需求。当前不能安全整文件或整个工作树盲目提交；需要逐差异隔离并审查，确认相关改动独立后才能进行本地阶段提交。本次不暂存、不提交、不推送。

## 尚未实测的边界

- 另一台电脑和真实华为同步盘具体账户、磁盘支持、云供应商写入限制、服务器/设备间同步传输结果，以及操作完成后的其他系统/同步限制。CLOUD_6 是路径兼容性检查通过，不等于远端提供商支持修改其 ACL。
- Windows UAC 弹出后手动拒绝/取消交互（此电脑配置无需交互；前端与错误分支有定向覆盖），以及较慢云盘上的真实长运行中途轮询。
- 独立导出恢复脚本仅运行语法/七种内存 ACL 自测，没有在任何实际用户库上执行。迁移前仍需检查实际权限、同步和所有数据是否可用。
