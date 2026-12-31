# 从 GitHub 安装和更新功能扩展

## 使用

1. 在新版 Windows FileLane 打开 **设置 → 功能扩展**。目录内置为 [sinnyun/FileLane-Extensions](https://github.com/sinnyun/FileLane-Extensions)，不用输入仓库、下载地址或 GitHub 令牌。
2. 在在线目录找到扩展，点 **安装**。安装完成后，在已安装列表里按需 **启用**。下载和检查更新不会执行插件。
3. 仓库发布更高版本后会显示当前版本与目标版本，点 **更新**。升级后默认停用，新版本需要重新启用；本地版本较新时不降级。同一版本不覆盖成不同内容。
4. 打开目录会检查更新（成功结果 10 分钟内复用）；点 **检查更新** 强制刷新，不必等缓存过期。仓库没有发布新包时，即使有新的源代码提交也不会出现更新。
5. 断网或 GitHub 不可用时，可查看上一次有效的目录。此时不从缓存安装；已有扩展仍可在本机使用，本地 ZIP 安装入口保留。**不**会后台静默安装、替换或启用扩展。

协议 3 / 4 的三维格式扩展需要新版宿主，详见 [通用三维预览扩展](extension-model-viewer.md)。

## 维护者如何发布

所有扩展在同一个 [独立仓库](https://github.com/sinnyun/FileLane-Extensions) 的 `extensions/<slug>/` 下管理。新增插件按该仓库 README 提供清单、源码、锁文件、样例和独立验收；已有插件升级时提高自己的版本号。按仓库流程推送 main，由 Actions 构建和验收，只在相应的 Windows x64 Release 资产实际发布后将条目写入正式 `catalog.json`。不要把本地 dist 路径或源码 ZIP 写进正式目录。**在已有扩展能力协议内新增插件/升级插件，不需要重发 FileLane 主程序。**

宿主只认内置仓库的 [正式目录](https://raw.githubusercontent.com/sinnyun/FileLane-Extensions/main/catalog.json)，只从对应 tag 和 asset 下载。每次安装前重读目录，核对所选 ID、版本与摘要，再把流式下载的实际长度、SHA-256、ZIP 内 manifest 的 ID 和版本进行匹配；任何不符不安装，不自动执行 worker。SHA-256 是目录与下载内容的完整性核验，不是独立签名或恶意代码检测。官方账号与发布流程本身属于信任边界。

## 定向复测（Windows）

在主仓库 `src-tauri` 目录下，先运行不依赖公网的边界测试：

```powershell
cargo test --offline --lib plugins::extension_host::catalog::tests
cargo test --offline --test extension_host_runtime rejects_invalid_package_schema_and_path_escape
```

需要验证真实 GitHub 时（Cargo 依赖已缓存；下面的测试本身需要联网）：

```powershell
# 可选：指定旧版本本地 ZIP，附带检验“已安装旧版 → 官方新版”
$env:FILELANE_CATALOG_OLD_ZIP = 'F:\AI\geren\FileLane-Extensions\dist\pnm-renderer\io.filelane.extensions.pnm-1.0.0-windows-x86_64.zip'
cargo test --offline --test extension_host_catalog real_github_catalog_install_and_update -- --ignored --nocapture
```

真实联网测试启动隔离配置的生产内核，从桌面相同的 IPC 获取当前目录，逐包下载并安装，核对实际清单、启停状态、错误选择不改变已安装数据；不向当前用户的配置安装、不启用插件、不打开可见桌面。UI 入口另见 `scripts/test-extension-catalog-browser.py`。
