# 资产库左栏：长分组回归

点击分区标题切换列表；再点一次收起。全部资产和六个分区标题（状态、来源、虚拟文件夹、智能文件夹、分组、标签）不随列表滚走。分区展开状态在本机记忆，不改资产库数据，切换分区也不清除筛选。来源移除、文件夹增改及标签搜索都在对应展开区。

## 在项目根目录复测
```powershell
python -B scripts/test-asset-sidebar-browser.py
python -B scripts/test-asset-indexed-source-browser.py
python -B scripts/test-eagle-vault-browser.py
bunx vitest run src/plugins/__tests__/archive-workspace.test.tsx
```

需要项目依赖、Python Playwright 和本机 Chrome。脚本启动临时 Vite 服务及无头 Chrome，进入实际资产库工作空间，用临时模拟的桌面 IPC 填充数据。控制台的 EVIDENCE 指向截图和 results.json；不读取个人资产，不操作 Windows 桌面，不测试系统级 OLE 或真实目录删除。

每种来源、虚拟文件夹、智能文件夹、分组、标签各 80 项，另含 80 个标签组。校验每个标题和「全部资产」命中点击，不只是判定节点存在；列表滚至末项后，侧栏、文档无额外纵向滚动，中央视图矩形不变。另覆盖键盘展开/折叠、重开恢复、跨区组合筛选、拖到嵌套目录及普通小库。以下「可视区」为分组列表本身，余下空间保留导航与工具栏。

| 窗口 | 分组可视区高度 | 整栏多余滚动 | 实测截图 |
|---|---:|---:|---|
| 1440×900 | 530 px | 0 px | [大窗口](archive-sidebar-1440.png) |
| 1080×720 | 316 px | 0 px | [标准窗口](archive-sidebar-1080.png) |
| 840×600 | 163 px | 0 px | [小窗口](archive-sidebar-840.png) |

[逐区结果和中央视图实测矩形](results.json)
