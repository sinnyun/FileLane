# 华为自动更新原归档：Windows 原生 UI 隔离验收（2026-12-30）
运行：`python -B scripts/test-archive-sync-isolated.py`。Windows 本机需要已安装 ZPAQ、Bun、Rust、Python Playwright、psutil 及项目已有 dev cache。不要与普通 FileLane 或其他 Rust 构建并行运行。
- 采用同一真实 Tauri WebView2 应用及 IPC；不是 js mock。
- 只在普通 TEMP 创建真实 ZPAQ 小归档/两个索引/原文件/(1) 复制件及 archive.json 共六个文件；将注册的 Huawei 同步根与 TEMP 路径作比较，拒绝在同步根测试（仅查注册值，不修改或列举用户的云盘文件）。
- 测试前备份正式 debug exe，测试后核对 SHA 恢复。不结束真实用户程序；操作仅限这次启动的测试进程。
- 最终退出码 0。见 [结构化结果](native-gui-checks.json)。
- 故意未在真实 Huawei 库启用自动写入；本用例验证普通目录拒绝和旧冲突扫描、角色设置与重新加载能力，真实成功路径及归档事务需要配合后端独立测试（不把这个 GUI 用例当作两台物理电脑云同步成功的证据）。
