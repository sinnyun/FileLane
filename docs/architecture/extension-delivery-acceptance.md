# 独立扩展交付验收（Windows / 本地离线）
适用目标：主程序不增加具体扩展特判，不重编主程序即可安装一个新 ID 的独立包及更新版本。Cordis 内部插件仍负责宿主生命周期；外部 ZIP 由子实例在原生 Worker 进程中执行。这份验收不修改用户真实安装目录、资料库或 GitHub 仓库。

## 已保留的扩展发行样例
源项目：与 FileLane 同级的 `FileLane-Extensions`（独立本地 Git 仓库）。以下 ZIP 是该仓库 `dist` 中此前独立构建的 Windows x64 发行格式样例。测试不重新包装它们作为生产更新，也不把它们复制进 FileLane 仓库。表中版本为扩展自身版本，非宿主协议版本。

| dist 子目录 | 扩展版本 | 核验能力 |
|---|---|---|
| svg-renderer | 1.0.0 | 旧 V1 媒体预览 |
| pnm-renderer | 1.0.0 → 1.1.0 | V1 PNG 缩略图/预览、同 ID 新版缓存签名与失效 |
| text-lens | 1.0.0 → 1.1.0 | V2 文本工具、检查器、后台，新版增加排版质量能力 |
| file-integrity | 1.0.0 | V2 SHA256 工具、检查器、后台校验 |
| waveform | 1.0.0 | V1 媒体 + V2 峰值/RMS 工具、检查器 |
| model-preview | 1.1.1 | SDK 侧 V4 网格/纹理预览、模型媒体与属性；需单独原生 3D 验收才能覆盖宿主网格缓存 |

扩展侧直接运行的 SDK 验收与宿主整合测试是不同层次；前者以真实各包原始 EXE 验证格式/协议，后者以生产 BridgeRegistry + Cordis 生命周期 + Worker 及实际原生媒体服务验证交付。未经明确验证的远程 GitHub 网络、真实用户安装和桌面点击不纳入通过结论。

## 一键复验
在普通（非管理员）PowerShell、主项目根目录运行。先确认扩展仓库 `dist` 保留对应版本，脚本需要明确指定版本，防止“测试旧包却自动取最新”。不需要访问互联网。

```powershell
$dist = (Resolve-Path '../FileLane-Extensions/dist').Path
function Package($slug, $id, $v) {
    Join-Path $dist "$slug/io.filelane.extensions.$id-$v-windows-x86_64.zip"
}
.\scripts\test-extension-host.ps1 -SvgZip (Package 'svg-renderer' 'svg' '1.0.0') `
    -PnmZip (Package 'pnm-renderer' 'pnm' '1.0.0') -PnmUpdateZip (Package 'pnm-renderer' 'pnm' '1.1.0') `
    -Report1Zip (Package 'text-lens' 'text-lens' '1.0.0') -Report2Zip (Package 'file-integrity' 'file-integrity' '1.0.0') `
    -ReportUpdateZip (Package 'text-lens' 'text-lens' '1.1.0') -WaveformZip (Package 'waveform' 'waveform' '1.0.0')
```

原生集成测试每个用例独立使用 Windows 临时目录，真实调用 `build_headless_kernel` 与生产 BridgeRegistry；不会读取/写入真实 FileLane 用户配置和资产。脚本的首轮 Cargo 编译是为了验收本次**宿主代码**；运行时测试会先启动同一个已编译宿主，再依次安装、更新和启用扩展，并不在包的更新过程中重新编译宿主。

独立扩展仓库中的 `python scripts/check_packages.py --update` 也可单独验证现有包的实际可执行行为，不编译 FileLane 主程序。首次创建样例包时从扩展仓库单独执行 `build.bat build <目录> --offline`，旧版包需保留，不用篡改最新版清单来冒充旧版。

## 重点新增的故障验收

- `extension_host_runtime::real_active_worker_survives_delivery_failures_and_index_recovery`：安装 PNM 旧版不会自动启用；显式启用后，尝试未知 schema、同版不同内容、正式新版写清单失败（占用临时备份目标目录）均拒绝，原版文件、安装索引、服务签名与实际 Worker 处理新文件不变。成功更新默认为禁用，启用新版。重启时自动隔离未知记录，其他合法扩展仍能实际渲染，未经识别的原记录保留；结构损坏时只读拒绝安装/卸载，人工恢复已知好索引再重启。最后停止/启动宿主，卸载并核对原件字节。
- `plugins::extension_host::catalog::tests::real_zip_bad_sha_and_identity_preserve_active_extension`：真实新版 ZIP 通过测试专用 loopback HTTP 服务送给生产响应校验器；相同长度但错误 SHA-256 被拒绝，通过 SHA 后身份/版本不符的包也被拒绝。旧版真实运行时仍可处理未缓存的输入。HTTP 只用于本机测试生产校验逻辑；生产下载的 HTTPS 和官方域名约束没有改变。
- `independent_sdk_packages_use_real_runtime_and_existing_media_services`、`real_tool_inspector_and_background_modes_with_cache_and_performance`：真实 V1/V2 包、新版本、高低级媒体入口、报告/缓存、后台手动/周期/变更触发、重启和卸载。独立临时合成 Worker 的超时和 V2 报告队列测试不替代正式 SDK 包。
- 旧 API 的 `protocolVersion=1` 只运行媒体；伪造 v1 工具声明不会让它获得 V2 调用能力。未知将来 schema/协议不猜测升级路径。

架构现状边界：外部 Worker 受宿主 Job Object、输入/输出和超时约束，但不是 Windows AppContainer 或签名认证；当前 SDK 扩展能力以已声明的媒体/只读报告/后台快照/中性 3D 数据为限。不能依靠该协议直接加载任意第三方 DLL、执行源文件写操作或加载任意自定义 UI；这些是明确的能力边界，不视为验收缺陷。

## 本轮验收结果
本节由实际运行日志填写；未运行项目不计通过。

- 独立仓库直接运行 `python scripts/check_packages.py --update`（2027-01-02）：真实 6 个扩展 ZIP，**184/184** 项检查通过。含 PNM 七种编码与真实版本更新、SVG 矢量像素、Unicode/UTF16/结构化文本、SHA256 与文件校验、PCM 网格波形/采样、3D 十一种格式/编码，各包输入/输出/协议错误拒绝；模型使用独立目录本地构建包，不能据此宣称官方 GitHub Release 字节与本地构建相同。
- 本次宿主验收所指定媒体/报告包的本地 SHA-256：

  | 包（版本） | SHA-256 |
  |---|---|
  | SVG 1.0.0 | `3f01e35c447a577e5ca0840f9141612d51afb7f1b79025c09a972bd66837398c` |
  | PNM 1.0.0 | `91290c197ad9607cec3e16a87a8fb604c620dceca6242733f3d17f03ec35f8e7` |
  | PNM 1.1.0 | `1118a79480d9ba38634b692b1d7ed72ba4a8737ecfa3c9d3c13a6da07428a28f` |
  | Text Lens 1.0.0 | `19e61178be0d160a70256b504273bc591623dafd4fb189161be6cd723b92123e` |
  | Text Lens 1.1.0 | `de89d935312a242018a59424d0c829ddcd08f4be1190a398c5943d2c55caacc3` |
  | File Integrity 1.0.0 | `5937582deac7e31695ae46f38f304a210f90a62cf5c29bf82e0b05e2e52d9354` |
  | WAV 1.0.0 | `0208a380ab9002c769274aa92666f227d0d8470fe9f0654663f269c2baaf0ba9` |
- 共享编译后的 Windows 本机原生验收 **5/5**（各测试进程独立；安装/更新测试期间没有重新编译主程序或扩展）：活跃扩展失败/恢复 6.21 s、真实 ZIP 摘要/身份拒绝 1.15 s、独立媒体原生服务 9.00 s、真实多模式和后台状态 26.96 s、合成真实 Worker 边界 28.86 s。两条新增故障测试在错误后以**新路径**强制实际旧 Worker 计算，不依赖缓存碰巧显示。
- 工具实际返回 4 个词和 SHA-256 指纹；混合 WAV 的检查器返回 8000 Hz、16 bit、峰值/RMS −8.725 dBFS，均使用样例。Text Lens 更新后添加新检查能力、PNG 缩略图/浏览器与资产库媒体入口的动态注册/失效、宿主关闭再启与卸载均通过。
- v2 合成 worker 实测 7 个并发请求中 3 个提前拒绝，后台最多 1 个运行中任务，硬超时 15.055 s，禁用宿主 501.48 ms，测试 Worker 残留 **0**。覆盖调用中止、重复请求 ID、坏报告、失效来源、取消和隔离。
- 观测性能（单轮、同机可能存在其他任务，非旧新版 A/B）：八次真实 Wav 冷预览中位 239.04 ms，热缓存 2.62 ms；八次双检查器冷中位 365.19 ms，缓存 1.42 ms；手动后台 140.48/155.64 ms；启用两个独立报告包 179.44/252.97 ms，两次暂停/卸载后 2 s 窗口宿主 process CPU 增量 0 ms。它们不能被解释为整程序启动/实际生产全库的性能基线。
- 原始代表性 native 输出、计时和环境说明保存在 `extension-delivery-evidence.json`。本轮没有尝试线上 GitHub 安装，未写用户真实安装配置；没有运行真实桌面 UI；3D 构建包 SDK/格式/网格已直测，专用 3D 主机网格缓存另需其独立测试目标。
