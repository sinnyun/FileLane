# 统一插件管理：实际界面验收

本轮将原来两个设置入口合并为 **设置 → 插件管理**。同一页上切换 **全部（已在本地的实现）、内置、已安装扩展、扩展仓库**。搜索、功能分类和状态筛选只有一份。保留内置前端/原生分组，借已有 UIService 设置贡献嵌入 ExtensionHost 的已安装与目录管理组件；没有新建插件数据库、第二份可写状态、额外面板或执行器。

- 前端、原生、独立包分别保留原有 ID，以来源命名空间区分（即使名称及 ID 相同也不合并）。内置的用途分类只是显示元数据，独立包的能力来自其真实安装清单。
- GitHub 仓库当前目录没有远程能力元数据。只有本机同版本清单可用于能力展示，其余明确显示“未声明能力”，不猜测。仓库和本地 ZIP 是交付渠道；本地安装记录没有来源证据时只称独立包。
- 内置启停仍调用 FrontendKernel / HOST_SET_BACKEND_PLUGIN；独立包安装、更新、启用、卸载仍经 ExtensionHostService，保留 SHA256/version 元组和原确认。不健康安装索引保持只读。更新或安装成功后不自动启用。
- 即使前端扩展宿主未启动或原生扩展宿主关闭，永久管理入口仍可恢复对应宿主；没有改写其他插件偏好。未编入当前版本的原生插件仅显示保留偏好，不提供虚假开关。
- 背景能力不再在设置页单独轮询并执行，规则、运行、结果入口移至现有工作区任务面板。设置只管理安装和能力启停。
- 原项目 AppShell 的备用插件管理入口复用同一管理组件；原“功能扩展”仍是设置搜索关键词。

## 最终交互证据

以下为实际 FileLane React 设置页面，运行真实 Cordis 与前端宿主；桌面 IPC、目录数据和安装动作在独立 headless Chrome 中受控模拟，**不是对用户安装清单或真实系统进行写入，也不是 Worker 执行性能测试**。截图为最终生产代码生成的实际页面（默认主题，设置面板 860 × 690，浏览器视口 1440 × 900）。

| 场景 | 证据 |
| --- | --- |
| 统一入口及来源 / 功能 / 状态控制 | [01-unified-all.png](01-unified-all.png) |
| 跨来源同名/同 ID 搜索仍为独立行 | [02-same-name-search.png](02-same-name-search.png) |
| 已安装列表的能力、操作、错误 | [03-installed.png](03-installed.png) |
| 仓库条目、更新与未声明能力 | [04-repository.png](04-repository.png) |
| 后端宿主停用后的显式恢复与只读操作 | [05-backend-recovery.png](05-backend-recovery.png) |
| 前端扩展宿主停用后的显式恢复 | [06-frontend-recovery.png](06-frontend-recovery.png) |

机器可读检查点见 [results.json](results.json)。

## 如何复测

PowerShell 在仓库根目录执行，无需操作用户桌面：

```powershell
python -B scripts/test-unified-plugin-manager-browser.py
python -B scripts/test-extension-catalog-browser.py
python -B scripts/test-extension-host-browser.py
bun x vitest run src/core/__tests__/cordis-frontend-contract.test.ts src/core/__tests__/plugin-config-native.test.ts src/plugins/feature-extension-host/components/ExtensionSettings.recovery.test.tsx src/plugins/feature-extension-host/logic/repository.test.ts
```

- 新统一入口 headless：**7/7** 个检查点，包含同名身份、共享筛选、真实组件点击、显式安装确认、停启恢复及损坏清单只读。
- 原仓库安装/更新 headless：**6/6** 个检查点，包含校验失败保留原版本、离线/恢复。
- 原 ZIP 安装与媒体浏览 headless：**9/9** 个检查点，包含启停、资产详情、lightbox、浏览预览、版本更新和卸载。
- 原配置、事件桥、安装清单恢复、远程目录定向 Vitest：**28/28**，共 4 文件。运行时真实 Windows 隐藏宿主验收由共享测试阶段单独记录，不以此模拟结果代替。
