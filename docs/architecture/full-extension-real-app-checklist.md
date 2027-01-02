# 真实桌面九扩展验收清单（合成资料）

配合 [test-business-real-app.py](../../scripts/test-business-real-app.py) 的同一隔离 Windows FileLane 进程使用。不会启动第二个主程序或在用户正式配置安装扩展。该阶段通过真实 Tauri WebView 的 `ipc_invoke` 与原生 BridgeRegistry 逐条调用；和前面用户实际界面点击验收分开记录，不把所有 IPC 调用描述成手动点击。独立 ZIP 首次安装、版本更新、启用、禁用、卸载分别保留状态。

## 可复现夹具

```powershell
cd F:\AI\geren\FileLane
python -B scripts/full_extension_fixtures.py
```

生成一个独立系统临时目录，输出 manifest.json，记录 9 个本地 ZIP 的实际路径、SHA-256、字节数、声明能力，及所有合成原件的 SHA-256。可在既有单次 real-app runner 调用 `make(private_root)`；不会写普通用户资料或原有扩展目录。安装包来自同级 FileLane-Extensions 仓库的 dist。本地构建不一定与线上 CI 字节相同。

| 版本/ID suffix | 真实声明能力 | 样例/重要预期 |
|---|---|---|
| svg 1.0.1 | thumbnail, preview | 6:4 红矩形 SVG，像素及比例 |
| pnm 1.1.0 | thumbnail, preview | 2×1 P6，一红一绿；另由真实 1.0.0 安装启用、失败保留、1.1.0 更新 |
| text-lens 1.1.0 | text-statistics; text-metadata; json-structure; text-quality; text-snapshot | 4 词/2 行、UTF-8 LF、JSON对象 2 根项 5 节点、1 空白行/2行尾空白/2 Tab/混合换行，背景实际采样 |
| file-integrity 1.0.0 | sha256-report; verify-sha256; file-fingerprint; integrity-snapshot | 内容 SHA-256 独立计算、正确+错误校验单、真实报告与文件变化触发 |
| waveform 1.0.0 | thumbnail, preview; audio-levels, audio-metadata | PCM 8000Hz/16bit/1600 帧，峰/RMS −8.725dBFS；实际 PNG |
| model-preview 1.1.1 | thumbnail, preview; model-metadata | 自生成四面体4三角、FLMESH02 真实交互网格缓存和 PNG |
| print-dimensions 1.0.0 | print-dimensions-batch, print-dimensions | PNG600×300 150.0124PPI，PSD150PPI，均101.6×50.8mm；PSB35000×1；两个文件同批与损坏拒绝 |
| image-metadata 1.0.0 | image-metadata-batch, image-metadata | JPEG120×60/EXIF300×150/方向6；双页 TIFF；两个文件同批与损坏拒绝 |
| tdraw-template-scan 1.0.0 | template_scan:tdraw_scan | 多组模板原件槽位与内置全字段一致、坏文件失败、禁用回内置 |

共 **25 个已声明能力**（4 缩略、4 预览、6 工具、8 检查器、2 后台、1 模板结构化扫描）。额外覆盖 3D 交互网格、普通启用后的实际注册、一致校验报告、同版本 ZIP 不同内容拒绝、取消真实活动请求、后台 manual / interval / on_change 及关闭、禁用后报告/任务不再暴露、卸载再安装。最终仅隔离 profile 的全部9包保持启用，所有后台任务关闭，合成源 SHA 保留，方便统一实际关闭重启的持久性验证。

`scripts/architecture-real-app-package-cases.py::exercise(page,root,report,api)` 会对每个声明能力独立记录一个 `ext:<slug>:<kind>:<id>` 项，并通过 `report.fullExtensions` 保存完整 V2 报表、M3 数据、实际使用包身份。检查器重复调用核对缓存，不以缓存命中替代初次功能验收；缩略图监听主程序真实返回事件且验证本地 PNG。每次安装/复用时，使用实际 ZIP 各文件相对路径、长度和字节计算宿主同序摘要，与隔离安装清单比对，防止同版本不同内容在测试中被误当成指定包。

最终通过数仅以 real-app-report 的实际结果填写。独立 Worker 先前测试不等价于实际 GUI/IPC。

## 本轮实际原生程序结果（2027-01-02）

同一真实 Windows FileLane / Tauri 隔离进程的九包段 **43/43 通过**；25/25 声明能力全部实调，9 个指定包在私有 profile 安装/复用并实际启用，9 包 ZIP 内容摘要均与原生安装清单精确一致。完整字段、原生返回、包摘要与分项记录见 [full-extension-real-app-evidence.json](full-extension-real-app-evidence.json)。

- 4 个缩略图能力均收到了真实 Tauri 事件，输出经实际 PNG 校验。SVG 256×171、PNM 2×1、WAV 256×92、3D 256×256；交互 3D FLMESH02 实际缓存480 bytes、4三角；另4种 PNG 预览结果通过。
- 6 工具、8 检查器、2 后台和 M3 结构化扫描结果全部通过。原生检查报告再次调用时实际缓存命中，示例尺寸检查首轮约310.09ms/重复8.53ms，TIFF首轮321.82ms/重复8.15ms；校验指纹使用同一文件先前其它检查时已有缓存，不当作冷测。该时长含真实IPC、复制及Worker，不是对既有功能的A/B提速。
- 两真实后台触发（10s 周期+源文件变化）在约11.17s观察窗口内均完成，结束均暂停。128MiB合成文件实际正在运行的SHA256请求被取消，旧请求退役、原件SHA-256一致。
- 旧 PNM 1.0.0 真实安装启用、同版本内容变更拒绝且旧版实际渲染新源、1.1.0成功更新后重新启用、缓存身份变化均通过。实际卸载/重装恢复、禁用后检查报告/工具贡献消失并可重启、M3禁用内置回退均通过。
- 阶段退出前 9 包全部处于真实启用状态，所有后台配置暂停，21 个未故意变更的合成输入哈希与初始一致；唯一允许变化的是本测试自己写入的 on_change 样本。

以上是统一启动流程中的**原生扩展阶段**结果，不把其它界面模块的点击失败或关闭重启状态混入这43项。普通真实用户数据、GitHub下载与线上发布未进行；主程序关闭/重启验证由总运行报告另列。
