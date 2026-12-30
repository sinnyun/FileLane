# FileLane 文档中心

**当前基线：`0.1.4`**（统一四工作空间、全局档案、Kubai 图标主题与一键签名发布）。

`docs/` 根目录仅保留 5 份最新的核心现行文档；各模块专题说明、历史规划、性能研究、阶段验收报告与截图证据已统一整理归档至 [docs/archive/](archive/README.md)。

## 现行核心文档

| 文档 | 用途 | 适用对象 |
| --- | --- | --- |
| [文档中心（本页）](README.md) | 现行文档入口与归档导航 | 所有人 |
| [现行功能与操作手册](CURRENT_FEATURES.md) | 浏览、项目画布、项目库、全局档案四个工作区的现行功能、手势、预览与数据安全边界 | 用户 / 开发 |
| [现行架构与代码索引](ARCHITECTURE_CURRENT.md) | Cordis 双端微内核、模块到源码位置映射、数据存储与安全边界 | 开发者 / Agent |
| [工作空间、面板与图标契约](workspace-architecture.md) | 四工作空间共享外壳、扩展点注册、Kubai 图标主题与防重复实现规范 | 开发者 / Agent |
| [Windows 安装、更新与发布](windows-release.md) | 安装包更新、`release.ps1` 一键签名发布流程与故障排查 | 发布 / 维护 |

## 归档与专题索引

需要查阅单个功能的详细设计、定向测试命令、性能基准或历史验收记录时，请前往 [归档总索引](archive/README.md)：

- **专题说明与测试**（`archive/specs/`）：含 [定向测试导航](archive/specs/TESTING.md)、[项目库](archive/specs/project-library.md)、[全局档案](archive/specs/PUBLIC_ARCHIVE.md)、[GitHub 软件管理](archive/specs/GITHUB_APP_DOWNLOADS.md)、[RustyFiles 集成](archive/specs/RUSTYFILES.md)、[插件设置声明](archive/specs/plugin-settings.md) 等。
- **规划与评审**（`archive/planning/`）：含 [工作室产品评审](archive/planning/STUDIO_PRODUCT_REVIEW.md)、早期画布重构方案与构想。
- **性能研究**（`archive/performance/`）：含 [大画布混合渲染机制](archive/performance/CANVAS_P6_HYBRID_INTEGRATION.md)、[性能回归指南](archive/performance/CANVAS_PERFORMANCE_TESTING.md) 与历史 CSV。
- **验收与截图证据**（`archive/acceptance/` · `archive/evidence/`）：各阶段验收报告与实测截图。
- **旧源码归档**：仓库根目录 [archive/material-tracks](../archive/material-tracks/README.md) 与 [archive/canvas-tracks](../archive/canvas-tracks/README.md)。

## 文档维护约定

- 仅维护上述核心现行文档，避免在 `docs/` 根目录堆积一次性阶段文档或散落截图目录。
- 新增或调整功能时，优先同步更新 [CURRENT_FEATURES.md](CURRENT_FEATURES.md)、[ARCHITECTURE_CURRENT.md](ARCHITECTURE_CURRENT.md) 或 [workspace-architecture.md](workspace-architecture.md)。
- 阶段性验收报告、实验记录或截图统一放入 `docs/archive/` 对应子目录。
