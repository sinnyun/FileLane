# FileLane 维护与定向测试导航

本页是后续开发的复测入口，不是新的运行报告。最近完整原生验收保存在 [0.1.3 工作台/管理员交互](ADMIN_WORKBENCH_INTERACTION_ACCEPTANCE.md) 与 [0.1.3 项目库锁](PROJECT_LIBRARY_LOCK_ACCEPTANCE.md)；历史性能结论见 [性能记录](CANVAS_PERFORMANCE_TESTING.md)。

**文件实际可用性回归：** 见[文件交互矩阵与一键入口](FILE_INTERACTION_TESTING.md)，从用户入口核对 Windows 磁盘、系统剪贴板及回收站，而非只检查回调。

## 原则与环境

- 优先复跑修改影响的模块，避免每次小 UI 改动做全量 Cargo/Vitest 或重复构建。单纯文档变更只检查路径、链接、表述和 Git 差异。
- 使用默认工作目录下已有 Bun、Rust 工具链；有关依赖见 [根 README](../README.md)。原生测试还需要 Windows、WebView2，以及各脚本说明的 Python Playwright/psutil 与依赖。
- 不用真实工作文件测试复制、移动、重命名、删除、ACL 和永久删除。不代用户批准 UAC，不调整系统安全策略。测试载入合成文件、独立 app ID、profile、端口、工作目录，失败保留诊断。
- `start-dev.ps1` 有强制结束目标端口监听和残留 FileLane 进程的旧行为。正常工作时用 [start-dev-isolated.ps1](../scripts/start-dev-isolated.ps1) 或对应隔离测试 runner；已启动正常软件请勿运行会争抢窗口/构建的其他脚本。
- 本地静态版本 `start-static.bat` / `start-static.ps1` 使用现有缓存和离线 Cargo 构建内嵌前端，源码不变时复用已生成的静态程序；发现已有 FileLane 就拒绝启动，不强关。测试与合成证据不能当正式安装、UAC 重启或不同系统的验收结果。

## 常用最小命令

从项目根目录打开 PowerShell：

~~~powershell
bun run typecheck
bun run test:web src/core/__tests__/file-browser.test.tsx
bun run guard:plugins
~~~

只运行相关 Rust 单测（示例为系统预览）：

~~~powershell
cargo test --offline --manifest-path src-tauri/Cargo.toml --lib core::system_quicklook -- --test-threads=1
~~~

如确实改变了宿主/插件架构，可用下列零插件回归；不需要在每个局部样式改动后运行。

~~~powershell
cargo test --offline --manifest-path src-tauri/Cargo.toml --no-default-features --test zero_plugin_host
~~~

## 按功能选择回归

| 修改范围 | 定向 Vitest / Rust（从根目录运行） | 独立真实 Windows 界面复测 |
| --- | --- | --- |
| 浏览和共享文件交互 | `bun run test:web src/core/__tests__/file-browser.test.tsx src/core/__tests__/file-browser-marquee.test.tsx src/shared/marqueeSelection.test.tsx` | [test-file-marquee-isolated.py](../scripts/test-file-marquee-isolated.py) |
| 文件名中间省略 | `bun run test:web src/shared/middleEllipsisText.test.tsx src/core/__tests__/file-browser-filename.test.tsx` | [test-filename-middle-ellipsis-isolated.py](../scripts/test-filename-middle-ellipsis-isolated.py) |
| 工作台几何、轮路由、框选、路径 | `bun run test:web src/plugins/feature-folder-workbench/logic/layout.test.ts src/plugins/feature-folder-workbench/logic/adjacentGeometry.test.ts src/plugins/feature-folder-workbench/logic/proportionalResize.test.ts src/plugins/__tests__/folder-wheel-routing.test.tsx src/plugins/__tests__/folder-blank-drag.test.tsx` | [test-workbench-geometry-isolated.py](../scripts/test-workbench-geometry-isolated.py)（边框、拖动、轮路由与几何） |
| 工作台文件选择/传输和焦点区 | `bun run test:web src/plugins/__tests__/folder-grid-selection.test.tsx src/plugins/__tests__/folder-grid-transfer.test.tsx src/plugins/__tests__/folder-focus-runtime.test.tsx` | [早期工作台脚本](../scripts/test-folder-workbench-isolated.py) · [焦点区脚本](../scripts/test-folder-focus-isolated.py)；按新交互查看下一行及最新几何 runner |
| 聚焦物理文件夹、反向浏览新标签和系统 QuickLook | `bun run test:web src/core/__tests__/focused-folder-browser.test.tsx src/plugins/__tests__/folder-browser-focus.test.tsx src/plugins/ui-quicklook/logic/hotkey.test.ts`；Rust `core::system_quicklook` | [test-folder-focus-browser-isolated.py](../scripts/test-folder-focus-browser-isolated.py) · [系统预览专项辅助](../scripts/filelane_system_quicklook_acceptance.py) |
| 版本同框与折叠 | `bun run test:web src/plugins/__tests__/folder-version-display.test.tsx` | [test-version-group-framed-isolated.py](../scripts/test-version-group-framed-isolated.py) |
| 浏览外联、线型及路径重开 | `bun run test:web src/core/__tests__/folder-reference.test.ts src/core/__tests__/browser-folder-reference.test.tsx src/plugins/__tests__/folder-reference-marker.test.tsx` | [test-browser-folder-reference-isolated.py](../scripts/test-browser-folder-reference-isolated.py)；此 runner 的 wheel/blank drag 已升级到新版行为 |
| 管理员启动设置 | `bun run test:web src/core/__tests__/admin-mode-settings.test.tsx`；Rust `core::admin_mode` | [test-admin-mode-isolated.py](../scripts/test-admin-mode-isolated.py)（独立测试身份，验证开关与冷读回，不自动 UAC） |
| 项目库防删锁、云路径、恢复脚本 | `bun run test:web src/plugins/workspace-library/library.test.tsx`；[专项 Rust 过滤与管理员 test](PROJECT_LIBRARY_LOCK_ACCEPTANCE.md#未来维护复测) · [独立恢复脚本纯内存自测](ARCHIVE_LOCK_RECOVERY.md#维护者的无实盘权限合成自测) | [test-project-library-lock-isolated.py](../scripts/test-project-library-lock-isolated.py) |
| 缩略、索引、设置 | `bun run test:web src/core/__tests__/settings.test.tsx src/core/__tests__/project-background-sync.test.ts`；Rust 可按 `plugins::thumb_generator`、`plugins::fs_indexer` 或相应子模块过滤 | 模块变更如果涉及显示/速度，选择涉及该模块的一项上方真实场景 |
| 大画布拖动、相机、保存与降级 | [性能复测指南](CANVAS_PERFORMANCE_TESTING.md) · [run-canvas-performance.ps1](../scripts/run-canvas-performance.ps1) | 按档位和 Variant 使用独立结果目录 |

Python 原生入口运行示例（全部从根目录、按需要选择一项，不后台重复启动）：

~~~powershell
python scripts/test-workbench-geometry-isolated.py
python scripts/test-file-marquee-isolated.py
python scripts/test-filename-middle-ellipsis-isolated.py
python scripts/test-version-group-framed-isolated.py
python scripts/test-folder-focus-browser-isolated.py
~~~

最新 runner 还支持减少重复构建的组合方式：

~~~powershell
python scripts/test-workbench-geometry-isolated.py --with-marquee
python scripts/test-filename-middle-ellipsis-isolated.py --with-version-group --with-focus-browser
python scripts/test-folder-focus-browser-isolated.py --canvas-space-only
~~~

系统 QuickLook 真实测试只在系统已安装应用、用户允许且没有现有预览时进行，使用合成文件，不能把管道 `sent:true` 当作外部窗口的渲染成功。真正的管理员助手 smoke 会调用系统 runas，必须由人审核系统授权；不能拿正常项目库当夹具。

## 性能、构建与正式发布

[性能复测指南](CANVAS_PERFORMANCE_TESTING.md) 有 PlanOnly、FixtureOnly、Smoke、Quick、Standard / Full 和独立 Variant 的完整命令。历史 production2 数据及复杂关系 fallback 未达标样例都留在 [P6 证据](canvas-p6-evidence/README.md)，不能用最新界面功能的测试替代性能复测。

正式 Windows 静态/发布构建、版本同步 5 处、签名更新清单与 Git 标签说明见 [windows-release](windows-release.md)。启动已发布软件、安装、实际用户配置切换、UAC 和真实设备之间的差异不由 Vitest 或一次离线构建替代。文档或历史归档整理本身不需要构建或发布。
