# M3 TraceDraw 模板扫描：实际工作区界面验收

## 如何复跑

在 FileLane 根目录（Windows、已安装 Chrome / Python Playwright 和项目 node_modules）：

```powershell
python -B scripts/test-template-scanner-browser.py
```

需重新捕获本地构建的交付 ZIP 中的真实槽位时：

```powershell
python -B scripts/test-template-scanner-browser.py --package-zip F:\AI\geren\FileLane-Extensions\dist\tdraw-template-scan\io.filelane.extensions.tdraw-template-scan-1.0.0-windows-x86_64.zip --capture docs\architecture\template-scanner-ui-evidence\worker-slots.json
```

无需构建主项目或安装插件到用户配置。脚本只从指定 ZIP 读取两个已知条目（manifest.json、bin/worker.exe），临时目录中启动独立 Worker，生成精确 protocol 5 响应及固定 slots.json；原始测试母版字节 SHA256 检查不变。浏览器使用私人 localhost Vite 服务器、独立浏览器存储以及模拟 Tauri IPC；实际 React UI/Cordis/资产库和工作室路径不替换，仅重放 Worker 槽位、模拟原生存储及事件。默认内置扫描响应在 UI 层重放相同槽位；原生内置与外置一致性由单独宿主测试覆盖。生成/校样不属于本测试（不会生成文档，校样模拟请求保持待定）。

## 证据

- [worker-slots.json](worker-slots.json)：真实独立 Worker 成功、旧版本与损坏输入的原始协议响应，输入字节、哈希以及槽位文件内容。
- 分发包 SHA256：`4267959927783990e3aacf95e466eecb5afcc44f8ad2eee1f8989448ba26f7b4`。
- ZIP 内 Worker SHA256：`c3ad280234a626bac33721c77d75f73e75ee5df8afb8777880943b82c291d7dc`。
- [results.json](results.json)：真实浏览器操作 9/9 通过，7 次扫描（1 次旧请求丢弃），6 次隔离合成内存清单持久化，包含扫描器 DOM 区域测量，无源文件或真实用户数据写入。
- 主资产详情下拉在 1440×900 下实测 230.59×32 CSS px；快捷资产库下拉 231×29 CSS px，均 100% 可见。首版截图发现双列操作区裁剪，已改为详情元数据下方独立全宽区域；快捷下拉从 19px 调整为主题标准控件样式。

| 场景 | 证据 |
|---|---|
| 首次默认内置扫描器，无外置请求 | [01-builtin-default.png](01-builtin-default.png) |
| 资产详情显式选择外置并得到完整槽位 | [02-extension-selected.png](02-extension-selected.png) |
| 损坏文档的真实错误出现，旧槽位与扫描时间保留 | [03-scan-error-retains-old.png](03-scan-error-retains-old.png) |
| 工作室第一组（两次同名文本保留原始描述符，显示一个文本列；另有图像共用变量） | [04-studio-first-group.png](04-studio-first-group.png) |
| 工作室第二组（另一页的项目名称变量） | [05-studio-second-group.png](05-studio-second-group.png) |
| 快捷资产库复用相同槽位与选择 | [06-quick-template.png](06-quick-template.png) |
| 统一设置停用扩展后即时回退内置，有解释且仍可扫描 | [07-disabled-fallback.png](07-disabled-fallback.png) |

真实浏览器还检查 CDR 原操作不展示 .tdraw 扫描器；快捷面板旧请求先进入、主资产库后调用且优先完成、旧响应迟到不能覆盖新字段；重新启用包恢复选中扩展。真实数据仓库、TraceDraw 应用窗口、原生宿主 transport、文档生成不在此脚本验收范围。本脚本不向用户资产库写入。
