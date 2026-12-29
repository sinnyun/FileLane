# Windows 安装与更新

在 [Releases](https://github.com/sinnyun/FileLane/releases/latest) 下载 Windows x64 的 `-setup.exe` 并安装。首次接入更新功能时需手动安装一次。

在「设置 → 软件更新」点击「检查更新」，无需登录。

发现新版本时请先保存工作。确认后客户端会下载同一仓库的安装包并验证 Tauri 签名，通过后关闭应用、覆盖安装并重新启动。取消会保留当前版本。若检查失败，请确认能访问 GitHub。

## 发布正式版

1. 同步递增 README 当前版本、package.json、src-tauri/Cargo.toml 的 FileLane 版本、src-tauri/Cargo.lock 的 filelane 包版本和 src-tauri/tauri.conf.json 五处，使用三段数字版本；不要替换同号的第三方依赖。运行 cargo check --manifest-path src-tauri/Cargo.toml 核对锁文件（已有本地依赖时可加 --offline）。
2. 按 [定向测试](TESTING.md) 验收变更，运行 bun run build 与更新模块专项测试。检查变更不包含私人文件、真实证据目录和构建缓存。用户授权发布时才提交并推送 main。
3. 在 Actions → Windows release 选择 main 手动运行，或推送与版本对应、指向该提交的标签（例如 v0.1.3）。普通 main push 只触发架构守卫，不自动发布安装包；每个版本仅走一个发布触发入口。标签必须与 tauri.conf.json 版本匹配。不要提前创建同名 Release，发布工作流负责创建。
4. 检查 Workflow 成功结果、Release 的安装包、对应 .sig、latest.json；清单版本、签名和下载地址必须匹配同一个安装包。仅当清单成功发布，旧客户端才会看到新的更新候选。

非发布的本地静态验证用根目录 start-static.ps1（可加 -Build），不会自动推送构建或结束正在运行的 FileLane；它不同于 GitHub 签名安装包，也不会自行验证线上更新。用户未要求发布时，文档整理或开发阶段的本地提交不触发新的版本与构建更新。

Actions 使用仓库密钥 TAURI_SIGNING_PRIVATE_KEY。请离线备份对应私钥，不要提交到 Git。丢失私钥后，旧客户端无法验证用新密钥签名的包。Tauri 更新签名与 Windows Authenticode 证书相互独立。
