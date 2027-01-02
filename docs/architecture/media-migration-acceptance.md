# M1-B / M2 媒体快路径与扩展格式报告验收

2027-01-02。Windows 本地 FileLane；两个候选独立包为 `print-dimensions` / `image-metadata` V2，只有只读 inspector/tool 声明，**没有 thumbnail/preview 声明，亦不改写图片像素**。PNG/PSD/PSB 印刷尺寸、JPEG/TIFF 图像元数据是独立专业报告，非替换现有缩略引擎。

## 现有路径和边界

- `AssetMediaRegistry` 按 provider priority 降序、ID 升序。原有内置 Raster/Design priority 10；已安装独立媒体包 priority 100。历史 SVG 重叠仍按既有规则使用独立 SVG 包，不悄悄改变已有工作流；PNM 和 OBJ 等由相应已安装包提供。不能由本轮得出“任意未来和内置格式冲突的独立包必定低优先级”，新增重叠媒体格式应独立审查。
- 常用 JPG/PNG/PSD/PSB/PDF/RAW/TIFF 等仍保持原有内置 provider；新两个包不拦截默认图像或系统查看。QuickLook、系统打开、项目缓存、文件身份/源数据均不移入报告 Worker。
- 原生媒体队列和缓存继续由 FileLane 所有，provider 版本 + 源修订用于隔离，预览输出为验证后的 PNG。外置 report-only 的缓存命中不应使历史媒体缓存重算；关闭/禁用提供方不允许继续返回已失效预览。
- 显式“扩展预览”和既有“查看 3D 模型”共用原 FloatingPanel 框架。前者静态 PNG，后者中性模型几何；不添加第二个窗口框架，不替代原系统预览。

## 实际用户入口 headless Chromium

新 `scripts/test-media-migration-browser.py` 真实 FileLane React/原样式、模拟 IPC：**7/7**。

1. 浏览选择 PNG/JPEG 看到对应的专业报告检查器，无对常用格式发出的 render-preview 调用；JPEG 报告工具出现在原右键菜单，扩展媒体菜单不存在。
2. 浏览 SVG 右键 → 扩展预览，真实通用浮窗；快速预览与默认打开仍分别发送原 QuickLook/系统打开命令。
3. 资产库同一检查器/显式预览，离线 SVG 不提供预览入口。
4. 画布实体 SVG 节点打开同一通用浮窗。
5. 通过真实画布节点工具栏打开聚焦文件夹，同一共享浏览卡片亦可打开静态扩展浮窗。
6. 模拟宿主预览失败提供安全说明，关闭后仍在原视图。
7. 从实际设置 → 插件管理 → 已安装扩展禁用历史 SVG，显式预览消失，原系统预览仍在。

原 `scripts/test-extension-model-menu-browser.py` **8/8** 复跑成功：通用浮窗拖拽/八向缩放/复开几何持久化、右侧面板关闭也可显式 3D、普通/离线/混选守卫、加载关闭取消、资产详情共享模型资源、画布共用入口及禁用/卸载撤销。

两测试是 headless Chromium 的真实 DOM/鼠标交互，所用图片/网格、扩展声明、IPC 请求及结果都是合成夹具。不声称试过真实桌面系统 QuickLook、实际源文件或真实 GPU 原生 Worker 渲染。截图见 `media-migration-evidence/`，逐项 JSON 为 `media-migration-browser.json` 和 `legacy-3d-menu-results.json`。

## Windows 真实 Worker 和 BridgeRegistry 复跑

独立测试 `src-tauri/tests/extension_business_migration.rs` 使用两个新只读报告 ZIP、历史 SVG/PNM/3D 三 ZIP 与真实合成 PNG、JPEG 样本。全部复制到独立 tempdir，创建私有 config/cache，普通权限，未接入真实用户数据。验收内容：默认禁用、显式启用；实际专业字段与单位、两个文件批量字段；错误扩展及坏格式报告；仅 inspector 同一源热缓存，禁用重启重新计算；原件 SHA/mtime 不变；PNG/JPEG 内置缩略缓存与 10 个内置 provider 签名，历史 SVG/PNM/OBJ 实际冷/热 PNG、停用回退；根级重启恢复配置。统一 native gate 在真实 Windows 普通权限下已执行成功（1/1，12.43 秒），以下命令可重复进行：

```powershell
$ext = 'F:\AI\geren\FileLane-Extensions'
$env:FILELANE_MIGRATION_PRINT_ZIP = "$ext\dist\print-dimensions\io.filelane.extensions.print-dimensions-1.0.0-windows-x86_64.zip"
$env:FILELANE_MIGRATION_IMAGE_ZIP = "$ext\dist\image-metadata\io.filelane.extensions.image-metadata-1.0.0-windows-x86_64.zip"
$env:FILELANE_MIGRATION_PRINT_PNG = "$ext\extensions\print-dimensions\sample.png"
$env:FILELANE_MIGRATION_IMAGE_JPEG = "$ext\extensions\image-metadata\sample.jpg"
$env:FILELANE_EXTENSION_TEST_SVG_ZIP = "$ext\dist\svg-renderer\io.filelane.extensions.svg-1.0.1-windows-x86_64.zip"
$env:FILELANE_EXTENSION_TEST_PNM_ZIP = "$ext\dist\pnm-renderer\io.filelane.extensions.pnm-1.1.0-windows-x86_64.zip"
$env:FILELANE_MODEL_TEST_ZIP = "$ext\dist\model-preview\io.filelane.extensions.model-preview-1.1.1-windows-x86_64.zip"
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --test extension_business_migration independently_delivered_business_reports_preserve_legacy_media_and_source_files -- --ignored --exact --nocapture
python -B scripts/test-media-migration-browser.py
python -B scripts/test-extension-model-menu-browser.py
```

计时分层：新报告每种 4 个独立源，对相同源从第一次报告到热缓存逐次采样；旧三包与内置 JPEG/PNG 各 1 次冷/热样本（热命中同时校验输出缓存路径及字节）。这些是小型合成文件的局部基准，不代表高分辨率艺术源、百万项目资产或整机性能；实测记录如下，完整原始采样为 [native-migration-metrics.json](media-migration-evidence/native-migration-metrics.json)。

### 原生 gate 实测结果

**1/1 通过，12.43 秒。** 真实五个独立历史/新包通过原生 BridgeRegistry 安装、启用、文件报告/解码、禁用/重新启用、重启恢复等验收；包含中文文件名双选报告及坏格式拒绝、源文件 SHA256/mtime 保持。内置 JPEG/JPG、PNG、PSD/PSB、PDF、RAW/DNG、TIF/TIFF 十个提供方签名均保持 `builtin-raster-design@1`；历史 SVG/PNM/3D 保留独立媒体提供方，新报告插件不接管旧缩略图。

| 路径 | 每组样本数（冷 / 热） | 冷端中位数 ms | 热端中位数 ms |
| --- | ---: | ---: | ---: |
| 内置 JPEG 缩略图 | 1 / 1 | 59.685 | 47.491 |
| 内置 PNG 缩略图 | 1 / 1 | 75.859 | 51.712 |
| 印刷尺寸检查器 | 4 / 4 | 126.453 | 1.092 |
| 图像元数据检查器 | 4 / 4 | 170.796 | 1.104 |
| 历史 SVG 渲染预览 | 1 / 1 | 457.978 | 2.711 |
| 历史 PNM 渲染预览 | 1 / 1 | 298.562 | 2.723 |
| 历史 3D 渲染预览 | 1 / 1 | 1166.434 | 2.773 |

这些冷端、热端属于同一次隔离执行的实测局部调用耗时，不是“改造前/改造后”的 A/B 试验。单样本项不能用于统计推断或倍数宣称；源为小型合成图片与模型，符合重复计算/缓存路径的功能验收，不反映浏览器界面 FPS、系统 QuickLook、复杂 PSD/RAW/PDF 的实际打开速度、系统缩略缓存命中率或用户真实图库负载。PSD/RAW/PDF 等由本次注册签名断言保护，不等价于逐格式真实文件解码验收。
