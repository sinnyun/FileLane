# FileLane

FileLane 是一款运行在桌面端的空间文件画布与项目文件管理器，基于双端对称的 **Cordis 微内核架构**（Tauri 2 + Rust `cordis-rs` + React 19 + React Flow + `cordis`）构建。

它允许你继续按原有习惯在磁盘中组织目录并使用外部设计软件保存/导出文件，同时在后台将散落的文件按 **「物料 × 演化链」** 串起来，帮助你快速回答三个问题：**最新稿在哪、还有什么没做完、改动某个文件会影响哪些下游或已发出文件**。

当前版本：`0.1.1`（主要面向 Windows 桌面端）。

## 核心功能

### 浏览模式与项目模式

- **浏览模式（Browse）**：纯 1:1 文件夹浏览、地址栏、面包屑、分栏与 QuickLook 快速预览；不引入项目概念，也不向目录写入任何文件。
- **项目模式（Project）**：基于 React Flow 的无限画布与空间文件树。自动识别目录角色（如参考、客户资料、设计、3D/渲染、审阅导图、制作、下单），支持版本折叠、连号图集折叠、物料轨道视图、演化链条追踪与发出记录管理。项目状态仅写入 `<root>/.filelane/project.json`，不自动移动、重命名或删除磁盘文件。
- **大画布混合渲染加速**：低倍率大图下自动对可验证的静态普通便签启用轻量画层，保留真实文件节点与完整交互，并在异常、密集连线或复杂重叠场景下安全回退到原生节点。可在「设置 → 项目画布」开关，或构建时设置 `FILELANE_HYBRID=0` 禁用。

### 项目库与安全归档

- 在标题栏切换至「项目库」，将包含多个项目子目录的根目录加入管理。支持多条件组合搜索（例如 `name:提案 tag=交付 -草稿`）、智能集合、按目录/时间/类型/名称分组与批量标注。
- 桌面端集成 `zpaqfranz` 提供分卷增量归档、只读检出、空间释放、退出归档、校验与清单重建。所有写/释放操作按项目加锁，并在写入或移入回收站前执行校验与冲突预检；Windows NTFS 本地盘支持归档分卷防删锁，只读挂载需配合支持挂载的引擎与 WinFsp。详情见 [docs/project-library.md](docs/project-library.md)。

### Windows 原生集成

基于 [RustyFiles](https://github.com/gelenmedya/rustyfiles)（固定提交 `f64254b`）与 Win32/COM 能力提供：

- **原生文件拖出**：支持从文件浏览器、画布与项目库直接将文件/文件夹拖出到外部 Windows 应用。
- **画布内拖放**：将本地文件节点拖至文件夹节点可执行同盘移动或跨盘复制（按住 `Ctrl` 为复制）；画布撤销不会撤销磁盘操作。
- **检索与预览**：`Ctrl+K` 优先匹配已索引文件名（支持 `*.png`、`ext:psd` 等语法）并由 `nucleo-matcher` 补充模糊结果，Windows 下可切换为系统 Windows Search 目录检索；支持 PSD/PSB、RAW 及多类设计文件（`.cdr`、`.ai`、`.fig`、`.sketch`、`.kra` 等）内嵌预览与缩略图磁盘缓存淘汰。
- **压缩包与文件操作**：复用 `rf-archive` 浏览 27+ 种压缩包格式，并通过 `rarchive` 流式读取压缩包内缩略图；磁盘重命名执行名称合法性校验，磁盘删除默认移入回收站。详情见 [docs/RUSTYFILES.md](docs/RUSTYFILES.md)。

### 安装与自动更新

- **直接安装**：前往 [GitHub Releases](https://github.com/sinnyun/FileLane/releases/latest) 下载 Windows x64 的 `-setup.exe` 安装包。
- **应用内更新**：在「设置 → 软件更新」点击「检查更新」（无需登录）。客户端会校验 GitHub Release 附带的 Tauri 签名，确认后覆盖安装并重启。完整说明见 [docs/windows-release.md](docs/windows-release.md)。

## 环境要求

| 工具     | 要求                                                     | 来源                                           |
| -------- | -------------------------------------------------------- | ---------------------------------------------- |
| 操作系统 | Windows（完整桌面能力需要 Windows + WebView2）           | `src-tauri/Cargo.toml` / `docs/RUSTYFILES.md`  |
| Bun      | `1.3.9`（最低 `>=1.3.0`）                                | `package.json`                                 |
| Node.js  | `>=22.22.2`                                              | `package.json`                                 |
| Rust     | `1.100.0`（`edition = "2024"`，`rust-version = "1.95"`） | `rust-toolchain.toml` / `src-tauri/Cargo.toml` |

首次构建 Rust 后端需联网拉取 `Cargo.toml` 中固定提交的 RustyFiles Git 依赖（`rf-archive`、`rf-win`、`rf-core`）。若使用项目库归档功能，需本机提供 `zpaqfranz`（优先查找 `%LOCALAPPDATA%\FileLane\tools\zpaqfranz.exe`）；只读挂载还需 WinFsp。

## 快速开始

```bash
git clone https://github.com/sinnyun/FileLane.git
cd FileLane
bun install --frozen-lockfile
```

### 启动开发模式

- **方式一：命令行启动**
  - 完整桌面端（Tauri + Vite）：`bun run dev`
  - 仅前端调试（无原生文件操作与系统集成）：`bun run dev:web`
- **方式二：Windows 一键启动脚本**
  - 双击 `start-dev.bat` 或运行 `.\start-dev.ps1`（默认监控 `5173` 端口，会自动开启 `RUST_LOG=info` 与 `RUST_BACKTRACE=1`）。
  - **注意**：`start-dev.ps1` 启动前会强制终止占用目标端口的进程以及残留的 `filelane.exe` 进程。若需在不干扰现有窗口的情况下打开隔离开发实例，请使用 `.\scripts\start-dev-isolated.ps1`。

## 常用命令

| 命令                                      | 说明                                                   |
| ----------------------------------------- | ------------------------------------------------------ |
| `bun run dev`                             | 启动 Tauri 桌面端开发模式                              |
| `bun run dev:web`                         | 仅启动 Vite 前端开发服务                               |
| `bun run build`                           | 执行架构守卫测试、TypeScript 类型检查与前端生产构建    |
| `bun run build:app`                       | 构建正式 Tauri 应用与安装包                            |
| `bun run build:app:debug`                 | 构建 Debug 桌面端二进制（不打包安装器）                |
| `bun run preview:web`                     | 预览已构建的前端产物                                   |
| `bun run typecheck`                       | 运行 `tsc -b` 类型检查                                 |
| `bun run lint`                            | 运行 `oxlint --deny-warnings`                          |
| `bun run format` / `bun run format:check` | 使用 Prettier 格式化或检查格式                         |
| `bun run guard:plugins`                   | 运行架构守卫与 Cordis 运行时测试                       |
| `bun run test:web`                        | 运行 Vitest 前端与架构测试                             |
| `bun run test:watch`                      | 以监听模式运行 Vitest                                  |
| `bun run test:backend`                    | 运行 `cargo test --manifest-path src-tauri/Cargo.toml` |
| `bun run test`                            | 依次执行类型检查、前端测试与后端测试                   |

验证零插件后端宿主能否独立编译并运行：

```bash
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --test zero_plugin_host
```

## 架构概览

FileLane 在前后端分别运行一套对称的插件微内核：

- **前端（`cordis`）**：`src/core/kernel/` 负责生命周期、服务与事件分发；`src/plugins/registry.ts` 自动发现 `src/plugins/*/index.ts` 并按 `manifest` 注册与启停。
- **后端（`cordis-rs`）**：`src-tauri/src/core/kernel.rs` 托管后端插件；所有内置后端插件均通过 `src-tauri/Cargo.toml` 的 feature 门控，可在 `--no-default-features` 下构建零插件宿主。
- **单一 IPC 通道**：`src-tauri/src/lib.rs` 仅向 Tauri 暴露单一动态命令 `ipc_invoke`，统一路由至 `BridgeRegistry`；后端异步事件通过 `ipc:push` 信封推送至前端。

### 目录结构

```text
FileLane/
├─ .github/workflows/          # plugin-guard.yml 与 release.yml CI/发布流程
├─ docs/                       # 架构设计、验收记录与专题使用文档
├─ scripts/                    # 隔离开发、性能基准与验收脚本
├─ src/
│  ├─ core/                    # 内核、浏览器工作区、文件工具与公共服务
│  ├─ plugins/                 # 前端 Cordis 插件（workspace-*/feature-*/ui-*）
│  ├─ shared/                  # 双端契约、领域类型与共享组件
│  └─ test/                    # 测试初始化
├─ src-tauri/
│  ├─ src/core/                # 后端内核、BridgeRegistry、宿主能力与 Win32 文件工具
│  ├─ src/plugins/             # 后端 Cordis 插件（受 Cargo feature 门控）
│  ├─ src/shared/              # Rust 端协议与领域定义
│  ├─ tests/                   # 集成测试（含 zero_plugin_host）
│  └─ tauri.conf.json          # Tauri 应用与更新配置
├─ start-dev.bat / .ps1        # Windows 一键开发启动脚本
└─ package.json
```

### 内置插件

**前端插件**（`src/plugins/`）：

- 工作区：`workspace-reactflow`（画布）、`workspace-library`（项目库）
- 核心功能：`feature-auto-layout`、`feature-canvas-profile`、`feature-flow-assist`、`feature-folder-container`、`feature-folder-focus`、`feature-folder-workbench`、`feature-layer-gizmo`、`feature-lineage-tracker`、`feature-lod-scheduler`、`feature-photowall`、`feature-project-intelligence`、`feature-web-host-bridge`
- 界面：`ui-dialogs`、`ui-inspector`、`ui-quicklook`、`ui-settings`、`ui-theme`、`ui-updater`
- 默认关闭：`feature-branch`（复制创建分支）、`feature-file-relation-card`（Schema 端口文件关系卡片）

新增插件设置项的方式见 [docs/plugin-settings.md](docs/plugin-settings.md)。

**后端插件**（`src-tauri/src/plugins/`，均为默认启用的 Cargo feature）：

- `fs_indexer`（`plugin-fs-indexer`）：基于 `ignore` 的并行目录遍历与内存索引
- `fs_watcher`（`plugin-fs-watcher`）：基于 `notify` 的文件监听与防抖
- `thumb_generator`（`plugin-thumb-generator`）：多核缩略图解码与持久化磁盘缓存淘汰
- `archive_vfs`（`plugin-archive-vfs`）：基于 `rf-archive` / `rarchive` 的压缩包只读浏览与流式读取
- `project_intelligence`（`plugin-project-intelligence`）：目录规则、物料与演化链推断、版本/图集折叠与复核提醒
- `project_library`（`plugin-project-library`）：多项目库索引、`zpaqfranz` 归档与防删锁支持

### 架构守卫规则

`src/core/__tests__/architecture-guard.test.ts` 在 `bun run guard:plugins` 和 `bun run build` 中强制校验：

1. `src/core` 与 `src/shared` 禁止导入插件或 `@xyflow/react`。
2. 任意插件禁止直接导入另一个插件，跨插件协作必须走内核服务。
3. `feature-*` 与 `ui-*` 插件禁止导入 `@xyflow/react`。
4. 插件禁止绕过 `BridgeService` 直接导入 `@tauri-apps/api/core`。
5. `src-tauri/src/core` 与 `src-tauri/src/shared` 禁止引用 `crate::plugins`。
6. `src-tauri/src/lib.rs` 的 `generate_handler!` 只能暴露 `ipc_invoke`。
7. 调用 Windows Shell/COM `rf_win` 路径 API 前必须经过 `win_path::to_os_path` 边界。

## 画布性能测试

仓库内置针对真实 Windows Tauri/WebView2 窗口的可重复画布性能验收工具，使用独立临时合成项目，不会接触真实工作目录：

```powershell
# 运行默认 Quick 档位（使用已有冻结参考包）
.\scripts\run-canvas-performance.ps1 -Profile Quick

# 修改代码后使用新 Variant 构建并测试（禁止覆盖历史基准包）
.\scripts\run-canvas-performance.ps1 -Profile Quick -Variant perf-next-01 -Build
```

环境依赖、档位说明与结果判读标准见 [docs/CANVAS_PERFORMANCE_TESTING.md](docs/CANVAS_PERFORMANCE_TESTING.md)。

## CI 与发布

- **架构守卫（[.github/workflows/plugin-guard.yml](.github/workflows/plugin-guard.yml)）**：在 `push` 与 `pull_request` 上运行 `bun run guard:plugins` 与 `bun run typecheck`（`windows-latest`）。
- **Windows 发布（[.github/workflows/release.yml](.github/workflows/release.yml)）**：推送 `v*` 标签或手动触发 `workflow_dispatch` 时构建带 Tauri 签名的 NSIS 安装包，并发布安装包、`.sig` 与 `latest.json` 至 GitHub Release（手动触发时可关闭 `publish` 仅做构建演练）。Tauri 更新签名与 Windows Authenticode 代码签名证书相互独立，发布前需同步递增 `package.json`、`src-tauri/Cargo.toml` 与 `src-tauri/tauri.conf.json` 中的版本号。

## 延伸文档

- [docs/PRODUCT_AND_TECH_PLAN.md](docs/PRODUCT_AND_TECH_PLAN.md)：产品定位、3+1 数据模型、默认目录规则与分阶段实现记录
- [docs/project-library.md](docs/project-library.md)：项目库浏览、搜索语法、`zpaqfranz` 归档与防误删保障
- [docs/RUSTYFILES.md](docs/RUSTYFILES.md)：RustyFiles 集成范围、设计预览、检索与缓存淘汰
- [docs/windows-release.md](docs/windows-release.md)：Windows 安装、在线更新与正式发布流程
- [docs/CANVAS_PERFORMANCE_TESTING.md](docs/CANVAS_PERFORMANCE_TESTING.md)：真实 WebView2 画布性能回归指南
- [docs/CANVAS_P6_HYBRID_INTEGRATION.md](docs/CANVAS_P6_HYBRID_INTEGRATION.md)：大画布混合渲染机制与回退边界
- [docs/plugin-settings.md](docs/plugin-settings.md)：插件设置声明规范

## 已知边界与注意事项

- 原生拖出、Win32/COM 文件工具、Windows Search 检索、NTFS 防删锁、WinFsp 只读挂载以及 NSIS 安装/自动更新目前仅在 Windows 桌面端完整支持；`bun run dev:web` 仅提供受限调试与模拟行为。
- 画布撤销仅作用于画布状态，不会撤销已执行的磁盘移动、复制、重命名或删除操作。
- 涉及大画布混合渲染的触笔/指针验证基于受信任 CDP 输入，真实物理手写笔压感与全部辅助访问场景不在已验证覆盖内。

## 许可证与第三方致谢

- `src-tauri/Cargo.toml` 中本项目声明为 **MIT** 许可证（仓库根目录当前未单独放置 `LICENSE` 文件）。
- 本项目使用了 [RustyFiles](https://github.com/gelenmedya/rustyfiles)（MIT 许可证），其许可证全文随安装包资源打包于 [src-tauri/RustyFiles-LICENSE.txt](src-tauri/RustyFiles-LICENSE.txt)。
