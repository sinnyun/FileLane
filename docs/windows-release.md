# Windows 安装与更新

在 [Releases](https://github.com/sinnyun/FileLane/releases/latest) 下载 Windows x64 的 `-setup.exe` 并安装。首次接入更新功能时需手动安装一次。

在「设置 → 软件更新」输入 GitHub 细粒度访问令牌，点击「检查更新」。令牌仅需选择 sinnyun/FileLane 仓库并授予 Contents 只读权限。输入框在提交后清空，客户端不持久保存令牌。无需提供签名私钥。

发现新版本时请先保存工作。确认后客户端会下载同一仓库的安装包并验证 Tauri 签名，通过后关闭应用、覆盖安装并重新启动。取消会保留当前版本。若检查失败，请确认能访问 GitHub、令牌未过期且有仓库读取权限。

## 发布正式版

1. 同步递增 src-tauri/tauri.conf.json、src-tauri/Cargo.toml 和 package.json 的版本号，使用三段数字版本。运行 cargo check --manifest-path src-tauri/Cargo.toml 并提交 Cargo.lock 变更。
2. 运行 bun run build 和 bunx vitest run src/plugins/ui-updater，提交并推送 main。
3. 在 Actions → Windows release 选择 main 手动运行，或推送与版本对应的标签（例如 v0.1.1）。同一版本只触发一次。
4. 检查 Release 的安装包和 .sig 文件及 updates 分支的 latest.json。更新清单指向 GitHub API 的安装包资产地址。仅当清单更新成功后，旧客户端才会看到新版本。

Actions 使用仓库密钥 TAURI_SIGNING_PRIVATE_KEY。请离线备份对应私钥，不要提交到 Git。丢失私钥后，旧客户端无法验证用新密钥签名的包。Tauri 更新签名与 Windows Authenticode 证书相互独立。
