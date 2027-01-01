# 工作区外壳回归验收

命令：`python -B scripts/test-action-icons-browser.py`。实际无头 Chromium，合成只读宿主数据，不执行真实文件操作。浏览 53、设置 10、项目 14、项目库 20，共 97 个有名称的图标样本。项目库没有归档写入。

原脚本创建于 4ed3bed，仍尝试点击设置导航中的「外观」等独立按钮；当前 HEAD ad66b66 的设置由 6 个具名 tab 与信息卡片组成。git diff HEAD -- src/plugins/ui-settings/components/Settings.tsx 在此次 AI 开发期间为空，说明该失败来自已有的测试选择器过时。仅维护原测试设置选择器，未更改设置或其它工作区的生产逻辑。
