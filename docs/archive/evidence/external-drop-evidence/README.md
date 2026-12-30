# Windows 系统外部文件拖入验收

此处验证的是资源管理器等程序向 FileLane **拖入真实系统文件**的接收链，不是界面内部拖卡片。结果见 [原生 OLE 验收记录](windows-native-ole.json)。

## 如何复测

使用 Windows 本机的开发环境（Bun、项目依赖、Rust、Python Playwright、Pillow、psutil、pywin32）。先正常退出 FileLane，并确保没有在构建；不要为了测试强行结束现有进程。在项目根目录选择一种方式：

- **自动验证接收链**：`python -B scripts/test-external-file-drop-isolated.py --drive-pointer`。仅在你愿意让出桌面鼠标时使用。独立 WinForms 进程提供真实 OLE/CF_HDROP 数据；两个隔离窗口之间拖放，不向界面派发伪造事件。如果测试源被遮住，可改由测试源主动发起 OLE，并仅在已核验的目标窗口内移动系统指针，结果会明确写出是哪种方式。
- **用自己的 Explorer 验证**：`python -B scripts/test-external-file-drop-isolated.py --explorer`。依次将终端打印的两个临时文件，从 Windows 资源管理器拖到隔离 FileLane 当前文件区的空白处。脚本不操作你的 Explorer，也不读写系统剪贴板。不需要用自己的文件。

脚本使用临时的浏览目录、档案目录与用户配置，仅在不占用已有 FileLane 或 Rust 构建时启动，并备份、恢复原调试 EXE。完整数据在终端打印的临时目录 `external-ole.json`。检查浏览目标文件及卡片；档案需要有且仅有一条索引、实际副本位于临时档案库、完整文件名可见。两处原文件和副本都必须通过 SHA-256 校验。若系统窗口层级或桌面操作妨碍安全测试，跳过不能算通过。

## 已实际验证的范围

2026-12-30，当桌面缩放为 150%，两个独立进程都是标准权限时，上述两个入口均通过真实跨进程 OLE 验收。使用的是测试源发起 OLE 并移动系统指针，不是来自 Explorer.exe 的人工按住/松开，也没有测试普通 Explorer 向管理员 FileLane 的跨权限投放。一次投放在多个 Tauri 监听范围都有记录，并不代表复制多次。没有得到可作比较的旧版真实投放，不据此推断旧版故障的唯一原因。
