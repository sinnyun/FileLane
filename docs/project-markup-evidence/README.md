# 项目画布标注调整实机前端验收

运行（项目根目录，Windows 已安装 Chrome、Python Playwright/psutil、Node 和项目依赖）：

```powershell
python -B scripts/test-project-markup-browser.py
```

本次通过 7 个检查组。采用当前生产前端、隔离 Vite + Chrome 真实页面、临时合成工程及浏览文件清单，文件路径统一映射为虚拟 `F:\演示资料`。不是原生 Tauri/Windows IPC 测试；未关闭、重启或接入用户现有 FileLane，未修改用户真实文件与设置。合成文件指纹前后一致。原生外部文件操作与窗口行为未在本轮验证。

- 项目标签、项目主目录完整 title，实际保存并读回旧版项目文档。
- 顶部集中画布工具、无重复入口。
- 文件夹标题路径在浮层外；真实点击打开排列与显示、分组/排序/版本/滑条显示，点击升降序后按 Escape 关闭并恢复 summary 焦点；标题、焦点区、主网格几何不变。
- 1 条已有边、6 个端口：隐藏后边不渲染，端口 visibility/pointer-events 禁用且实际 hit-test 不命中；恢复后端口坐标与关系数据、相机、节点位置不变。
- 58% 缩放下分区三点菜单实际鼠标命中并打开。
- 960×640 窗口下中央项目栏保存、浏览均无遮挡且实际命中；顶部可横向滚动，关系开关可触发。
- 项目状态栏浏览动作切换到对应实际浏览工作区目录。

证据：`project-markup-checks.json` 为逐组结果；`project-markup-folder-popup.png`、`project-markup-ports-on.png`、`project-markup-ports-off.png`、`project-markup-narrow.png` 为最终实际隔离浏览器截图。
