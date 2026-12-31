# 独立功能扩展宿主专项验收

功能扩展包与内置 Cordis 程序插件不同：外部扩展按 SDK 协议产出本地 ZIP，FileLane 的 `extension_host` 管理包、授权启停及运行，借由原有媒体服务接入浏览、画布、资产库。独立包不需要进入 Vite 源码发现或重构主程序。

在线获取与升级：[GitHub 扩展目录：使用、发布与定向复测](extension-host-online.md)。

## 复测方法（Windows）

1. 在独立 `FileLane-Extensions` SDK 项目中构建 SVG 与 Netpbm（PNM）、文本分析（Text Lens）、文件完整性（File Integrity）和 WAV 波形（Waveform）的正式 ZIP，以及下一版本 PNM ZIP。不要把仓库源代码 ZIP 当作扩展包。
2. 用普通（非管理员）Windows PowerShell 启动 `FileLane` 项目内的脚本：

```powershell
./scripts/test-extension-host.ps1 `
  -SvgZip 'F:\AI\geren\FileLane-Extensions\dist\svg-renderer\io.filelane.extensions.svg-1.0.0-windows-x86_64.zip' `
  -PnmZip 'F:\AI\geren\FileLane-Extensions\dist\pnm-renderer\io.filelane.extensions.pnm-1.0.0-windows-x86_64.zip' `
  -PnmUpdateZip 'F:\AI\geren\FileLane-Extensions\dist\pnm-renderer\io.filelane.extensions.pnm-1.1.0-windows-x86_64.zip' `
  -Report1Zip 'F:\AI\geren\FileLane-Extensions\dist\text-lens\io.filelane.extensions.text-lens-1.0.0-windows-x86_64.zip' `
  -Report2Zip 'F:\AI\geren\FileLane-Extensions\dist\file-integrity\io.filelane.extensions.file-integrity-1.0.0-windows-x86_64.zip' `
  -ReportUpdateZip 'F:\AI\geren\FileLane-Extensions\dist\text-lens\io.filelane.extensions.text-lens-1.1.0-windows-x86_64.zip' `
  -WaveformZip 'F:\AI\geren\FileLane-Extensions\dist\waveform\io.filelane.extensions.waveform-1.0.0-windows-x86_64.zip'
```

实际文件名可因 SDK 版本调整。如果没有下一版本的包，可省略 `-PnmUpdateZip`；测试将临时提升同一个 worker 的 manifest 版本，仅证明升级生命周期和缓存隔离，不宣称不同版本渲染逻辑已验证。`-SkipTimeoutProbe` 可跳过需要 Rustc 构建临时故障 worker 的较慢用例。

脚本只运行 `src-tauri/tests/extension_host_runtime.rs` 和 `src-tauri/tests/extension_host_modes.rs` 的专项用例。只给出 SVG/PNM 包时可单独复测 V1 媒体能力；给出两个报告包时自动运行全模式验收；WAV 包是第三个独立媒体样本，进一步验证同包 V1 媒体和 V2 报告的兼容。两组用例通过 `build_headless_kernel` 启动实际生产 `BackendKernel`、Cordis fibers、BridgeRegistry、资产库及缩略图插件，并直接调用与桌面单一 IPC 入口相同的命令/服务。未启动用户真实窗口，也不读写真实资产库；全部素材和临时配置都置于临时测试目录。

## 验收覆盖

| 用例 | 实际验证 |
| --- | --- |
| 包拒绝与隔离 | 未支持 schema、`../` 路径逃逸、Windows 大小写冲突不能进入已安装列表 |
| 独立 SDK 安装 | 从两个真实已构建 ZIP 识别出不同 ID/能力；安装后经授权启用；SVG/PNM 实际媒体输出 |
| 真实业务入口 | 独立 preview API 产出 PNG；浏览/画布 `THUMB_REQUEST_BATCH` 发出真实 `thumb:batch-ready`；资产库 `AssetThumbResolverService` 产出 WebP |
| 缓存与升级 | 重复预览复用同一版本的缓存；独立 PNM 更新后签名/cache key 更新、输出变化，旧版本不可静默覆盖 |
| 多扩展与生命周期 | 同后缀两个 provider 时禁用当前 winner、剩余 provider 接替；宿主停用撤销贡献与 IPC，重新启用按配置恢复；卸载后回到原有 provider |
| 超时和取消 | 合成 worker 请求挂起，验证真实超时；宿主停止期间取消另一次请求；检查测试创建的唯一进程不残留 |
| 资产安全 | 测试源文件字节保持不变 |

### 全五类模式增量验收

| 模式 | 真实独立包及能力 |
| --- | --- |
| thumbnail | SVG、PNM、WAV 实际位图 |
| preview | SVG、PNM、WAV 实际位图，宿主缓存 |
| tool | 文本词数统计、真实 SHA256、校验单正反对比、WAV PCM 音频峰值和 RMS |
| inspector | 文本编码/行数、JSON 根结构、文件指纹、WAV 采样率 |
| background | 周期文本快照、文件完整性快照；手动、间隔、变更触发、暂停、重开配置 |

第二组验收还包括：真实重复命中、独立 worker 时间戳证明同一源版本并发冷请求合并、实际文件变化淘汰过期报告、非法结构化字段拒绝、不缓存错误报告、重复任务 ID 和前台有界队列、后台竞争单一并发槽、暂停/取消/宿主停止、调用方离开时自动取消以及进程超时及清理。给出 `ReportUpdateZip` 时，从外部独立更新 Text Lens 后还可在不重新定义主程序能力或服务的情况下看到新增 `text-quality` 检查器。

复测日志中 `EXTENSION_MODE_METRICS_JSON` 输出真实耗时（毫秒）：宿主启动、包安装并启用、工具冷执行、8 次新文件检查器冷执行与同文件缓存命中、手动后台执行、可选 WAV 新文件预览与热缓存，并记录暂停/卸载后的 2 秒宿主进程 CPU 采样；`EXTENSION_MODE_PROBE_JSON` 输出实际超时、过量并发拒绝、后台并发观察值和宿主停止耗时。

这些采样是当前电脑上的真实小样本，不是整个资产库的吞吐量或跨设备承诺。每一冷态文件独立写入临时目录，热态调用读取同一源文件和同一 provider 版本；记录的是生产 IPC/本地 worker 的端到端延迟。空闲 CPU 仅含当前宿主进程（不包含其他应用或单独子进程），测试另核对自己的 worker 无残留。

### 2026-12-31 冻结版 Windows 实机指标

Windows 普通权限（Medium integrity），每个 cold / warm 项 8 次样本，报告检查器同时有 Text Lens、File Integrity 两个独立 worker；WAV 为合成 PCM。实际运行结果：

| 指标 | 冷态中位 / P95 | 缓存中位 / P95 |
| --- | --- | --- |
| 双检查器报告 | 293.83 / 298.40 ms | 1.41 / 1.63 ms |
| WAV 波形预览 | 269.95 / 337.19 ms | 3.24 / 3.83 ms |

宿主启动 8.44 ms；两个报告包安装并启用 216.93 / 310.71 ms；两种工具首次执行 157.04 / 194.17 ms；两种手动后台报告 133.13 / 172.55 ms。暂停、卸载后各 2 秒宿主进程 CPU 时间增量均测得 0 ms（仅为该采样精度下的结果）。

实际文本样本 23 字节、2 行、4 词；WAV 样本为 8000 Hz、单声道、1600 采样帧、0.2 秒、16 bit，峰值及 RMS 均为 -8.725 dBFS。Text Lens 1.0 到独立 1.1 的升级在同一宿主中出现新增 `text-quality` 检查器。无需为新增能力修改宿主、源文件未被改写。

实际异常注入结果：V2 15 秒超时测得 15,040.10 ms；7 个并发前台请求有 3 个提前拒绝，运行中的重复请求 ID 被拒绝；两个后台任务竞争时观察到最多 1 个在运行；宿主停用并等待 worker 回收耗时 504.09 ms，测试创建的唯一命名 worker 进程最终残留 0。真实 caller-drop 的工具、手动后台两条路径、主动取消和宿主关闭均已通过。原始测试文件字节未被意外改写。

性能结论：热态足够快；当前小样本不支持再引入常驻第三方进程的必要性。冷态开销主要包含每次独立 worker 启动、包完整性校验及私有输入副本，两个不同 provider 冷态顺序执行约 0.3 秒。更大的真实资源和高并发需另行测试，不能据此承诺倍数或整个应用性能提升。

## 审计和边界

- Cordis Rust 0.11.1 `FiberHandle::dispose().await` 是显式生命周期操作，Drop 句柄不是清理；宿主停止需等待所有动态子 fiber 及 worker 结束。
- Cordis TS 3.18.1 动态插件对象按身份注册，外部扩展 ID/版本的独立生命周期必须与后台状态协调。
- 本版本是本地用户信任的原生扩展，不是可执行不受信任第三方代码的操作系统沙箱。普通权限 EXE 仍可能访问普通用户有权读写的文件；安装 ZIP 不等于信任执行，管理员模式不能启动 worker。不要把未知来源 ZIP 当作普通素材导入并在不审查时启用。
- 媒体协议 V1 保持兼容；V2 需要 worker 显式声明 `protocolVersion: 2`，才提供 tool/inspector/background 报告能力。当前 V2 为明确选中文件的只读报告，宿主无通用任意文件修改/保存输出接口，不能将它当作已经实现所有 Eagle 插件或文件写入功能。
- 此测试不等于实际 Windows 桌面上下文的点击验收；前端使用独立 headless UI 验收检查设置与交互，系统 QuickLook 路由保持原样，不在本次变更中替换。
