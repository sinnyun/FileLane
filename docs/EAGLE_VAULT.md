# 在资产库里使用 Eagle 素材

Eagle 素材包和 Eagle 资源库是两个入口。先在 FileLane 打开（或新建）自己的**资产库**，不要把 Eagle 的 .library 目录选作 FileLane 资产库存储目录。

| 手上有什么 | 从哪里进入 | 文件放在哪里 |
| --- | --- | --- |
| 分享的 `.eaglepack` | 左侧选目标虚拟文件夹 → 工具栏 **Eagle → 导入 Eagle 包…** | 解包后保存独立托管副本。确认框会显示完整的目标文件夹。 |
| 已存在的 Eagle 资源库 | **Eagle → 索引 Eagle 资源库…**，选择库目录 | 原文件留在 Eagle；FileLane 只保存索引和自己的数据。 |
| 已经移动或改名的原库 | 资产库左侧 **来源** 中找到原来那一行，点 **重新定位** 图标 | 选择新位置，核对界面显示的原、新路径后确认。不要再新建一个来源。 |

- 也可将**一个**素材包或 `.library` 目录拖到资产库或左侧虚拟文件夹，使用相同确认流程。请分开处理不同类型，不与普通文件混合拖入。
- 在虚拟文件夹内导入时会保留目标。包里的目录结构会成为其下的虚拟文件夹；这是 FileLane 的分类，不等于把文件按这些层级写进某个原始目录。
- 在左栏用文件夹、标签等筛选；选中素材后可在右侧查看评分、主色、备注、来源链接等已映射字段。有 Eagle 批注时展开 **Eagle 批注** 阅读原文。这个视图不是 Eagle 批注编辑器。
- 迁移后按**旧来源**重新定位。如果选错库，界面显示原因，并保留原来位置。不要用「删除磁盘原文件」来解除索引；Eagle 索引项只提供安全的「仅移除索引」。
- 未验证的第三方格式、损坏包，请保留原包和原库。导入或索引不是运行 Eagle 插件，也不会替代 Eagle 界面。

## 前端验收（示例，不触碰真实库）

在 FileLane 仓库根目录执行：

```powershell
bun x vitest run src/plugins/feature-public-archive/logic/eagleVault.test.ts src/plugins/__tests__/archive-workspace.test.tsx
python -B scripts/test-eagle-vault-browser.py
```

第二条使用本机 Chrome、Python Playwright 与项目内 Vite 依赖。它在临时目录启动隔离无头浏览器，实际点击 FileLane 的「资产库」，有意模拟 Windows 选择器与 IPC 回执。不操作用户当前窗口、Eagle 或真实资产库。终端首行给出此次证据目录。截图：[导入目标](eagle-vault-evidence/pack.png)、[迁移前后路径](eagle-vault-evidence/relink.png)；[此版本走查结果](eagle-vault-evidence/results.json)。

这组用例证明界面、选择、确认、数据路由和错误反馈；不能以它来证明用户自己的 .eaglepack 兼容或迁移成功。

## Windows 真实后端验收（2026-12-31）

在仓库根目录执行以下命令。已有依赖缓存时不访问网络，不启动用户的 FileLane 或 Eagle，不读取真实素材库：

```powershell
Push-Location src-tauri
try { cargo test --offline --lib plugins::asset_vault::eagle::tests -- --nocapture } finally { Pop-Location }
```

本次通过 **10/10**（0 失败，跳过 230 个其他测试；增量编译 24.31 秒，定向测试运行 0.48 秒）。与上面的浏览器 UI 验收不同，这些测试调用真实 Rust 导入流程、真实 SQLite、真实 Windows 临时目录与 ZIP；其中一例注册实际 IPC Bridge，依次发送索引、重定位、导入请求，核对提交后才发布的事件，以及错误目标库拒绝写入。

验收项：

- 两种合成包：含 `pack.json` 的原生布局和封装一层 `.library` 的 ZIP。实体复制到 FileLane 管理目录、目录层级与所选虚拟目录对应、同包导入两个目标及根目录后分别保留目录树、始终共用一份托管实体，原包移走后仍可读取已导入资产。
- 原地索引后资料仍在 Eagle 库，库文件逐个比对字节不变。模拟目录改名和移动、冷开 SQLite，验证 ID、源标识、评分、本地标签和整理目录保留。错误库、同路径换库、找不到的旧位置都没有覆盖原索引。
- 标签、目录名称、备注由 Eagle 更新时，与 FileLane 自己的编辑进行合并；原字段、批注、调色信息、包头与条目 sidecar 的冲突值可保留。明确的 URL 书签无需实体；仅有来源网址的普通文件缺失时，不能被伪装为已成功导入的书签。
- 无效目标、非规范路径、素材缺失及在已有托管复制后失败，都不提交半成品，不影响先前无关记录。

测试样本按 Eagle 磁盘格式在临时目录生成，没有使用用户的真实 Eagle 导出包，也未执行物理跨盘搬移或控制 Windows 原生文件选择器。因此不能把这些结果当作某个具体第三方包、真实设备或云盘迁移已验收。
