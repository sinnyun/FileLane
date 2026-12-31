# 独立功能扩展宿主专项验收

功能扩展包与内置 Cordis 程序插件不同：外部扩展按 SDK 协议产出本地 ZIP，FileLane 的 `extension_host` 管理包、授权启停及运行，借由原有媒体服务接入浏览、画布、资产库。独立包不需要进入 Vite 源码发现或重构主程序。

## 复测方法（Windows）

1. 在独立 `FileLane-Extensions` SDK 项目中构建 SVG 与 Netpbm（PNM）的正式 ZIP，以及下一版本 PNM ZIP。不要把仓库源代码 ZIP 当作扩展包。
2. 用普通（非管理员）Windows PowerShell 启动 `FileLane` 项目内的脚本：

```powershell
./scripts/test-extension-host.ps1 `
  -SvgZip 'F:\AI\geren\FileLane-Extensions\dist\svg-renderer\io.filelane.extensions.svg-1.0.0-windows-x86_64.zip' `
  -PnmZip 'F:\AI\geren\FileLane-Extensions\dist\pnm-renderer\io.filelane.extensions.pnm-1.0.0-windows-x86_64.zip' `
  -PnmUpdateZip 'F:\AI\geren\FileLane-Extensions\dist\pnm-renderer\io.filelane.extensions.pnm-1.1.0-windows-x86_64.zip'
```

实际文件名可因 SDK 版本调整。如果没有下一版本的包，可省略 `-PnmUpdateZip`；测试将临时提升同一个 worker 的 manifest 版本，仅证明升级生命周期和缓存隔离，不宣称不同版本渲染逻辑已验证。`-SkipTimeoutProbe` 可跳过需要 Rustc 构建临时故障 worker 的较慢用例。

脚本只运行 `src-tauri/tests/extension_host_runtime.rs` 的相关用例。它通过 `build_headless_kernel` 启动实际生产 `BackendKernel`、Cordis fibers、BridgeRegistry、资产库及缩略图插件，并直接调用与桌面单一 IPC 入口相同的命令/服务。未启动用户真实窗口，也不读写真实资产库；全部素材和临时配置都置于临时测试目录。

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

## 审计和边界

- Cordis Rust 0.11.1 `FiberHandle::dispose().await` 是显式生命周期操作，Drop 句柄不是清理；宿主停止需等待所有动态子 fiber 及 worker 结束。
- Cordis TS 3.18.1 动态插件对象按身份注册，外部扩展 ID/版本的独立生命周期必须与后台状态协调。
- 本版本是本地用户信任的原生扩展，不是可执行不受信任第三方代码的操作系统沙箱。普通权限 EXE 仍可能访问普通用户有权读写的文件；安装 ZIP 不等于信任执行，管理员模式不能启动 worker。不要把未知来源 ZIP 当作普通素材导入并在不审查时启用。
- 当前实现仅验证 thumbnail/preview，不能把未来 tool/inspector/background 的预留协议声明当作已运行的能力。
- 此测试不等于实际 Windows 桌面上下文的点击验收；前端使用独立 headless UI 验收检查设置与交互，系统 QuickLook 路由保持原样，不在本次变更中替换。
