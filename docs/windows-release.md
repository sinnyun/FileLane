# Windows 安装与更新

在 [Releases](https://github.com/sinnyun/FileLane/releases/latest) 下载 Windows x64 的 `-setup.exe` 并安装。首次接入更新功能时需手动安装一次。

在「设置 → 软件更新」点击「检查更新」，无需登录。

发现新版本时请先保存工作。确认后客户端会下载同一仓库的安装包并验证 Tauri 签名，通过后关闭应用、覆盖安装并重新启动。取消会保留当前版本。若检查失败，请确认能访问 GitHub。

## 发布正式版

**推荐：双击根目录 `release.bat`，或执行 `.\release.ps1`。** 只适用于准备发布 FileLane 正式更新的开发机，不用于普通开发构建。需安装 Git、GitHub CLI（已登录有仓库写权限的账号）、Python 3.12+，并有 Rust/Cargo（用于小型签名验证器）。不需要在本机提供 GitHub Actions 的私钥或构建整个 Tauri 应用。

1. 发布前先按 [定向测试](archive/specs/TESTING.md) 验收本次变更，并自行提交明确要发布的代码。脚本会检查 main、origin、远端最新提交以及工作树；存在任何未提交或未跟踪文件便停止并列出路径，绝不会自动暂存用户的其他改动。
2. 脚本核对 README 当前版本、package.json、src-tauri/Cargo.toml、src-tauri/Cargo.lock 的 filelane 包和 src-tauri/tauri.conf.json 五处版本；按当前版本和远端版本递增 patch（如 0.1.3 → 0.1.4），只更新这五处并单独提交。Bun 锁文件目前无根版本字段，不修改依赖或 bun.lock。
3. **本地极速模式（`.\release.ps1 -Local`）**：先在本机校验签名私钥、完成热构建与签名、用 `minisign-verify` 校验安装包与 `latest.json`，**通过后**再 `git push --atomic` 推送 main 与 tag，最后复用草稿上传 → 按 ID 回读校验 → 正式公开流程。
4. **云端 CI 模式（`.\release.ps1`，备用）**：创建对应版本的 annotated tag 并使用 `git push --atomic` 同时推送 main 与 tag，随后显式 dispatch `Windows release` 工作流。CI 先验收版本身份，构建 signed EXE，再把安装包、同名 .sig、latest.json 上传为草稿，重新下载确认字节、签名及版本 URL，只有全部通过才公开正式 Release。签名使用 Tauri updater 同版本的 minisign-verify 与客户端内置公钥校验。签名携带版本字段时也必须一致；旧签名没有此字段时不声称签名绑定版本。脚本最后验证实际 GitHub Release、latest 指向、三个资源和下载回来的安装包签名。输出“正式版本发布已验证”时才代表已发布。绝不运行下载的 EXE。

### 常用操作

| 目标 | 命令（PowerShell） |
| --- | --- |
| **本地极速构建、签名并直传 Release（默认，`release.bat` / `.\release.ps1`）** | `.\release.ps1`（兼容 `-Local`） |
| 指定本地私钥路径（默认 `~/.tauri/filelane-release.key`） | `.\release.ps1 -KeyPath D:\keys\filelane.key` |
| 只读检查下一版本计划，不写文件、不推送 | `.\release.ps1 -Plan`（可加 `-CI` 预览云端模式） |
| 云端 CI 下一 patch 正式发布（备用，手动 dispatch） | `.\release.ps1 -CI` |
| 指定新三段版本，必须大于现有版本 | `.\release.ps1 -Version 0.2.0` |
| 发布失败、关闭窗口/超时后继续同一版本 | `.\release.ps1`（或加 `-CI` 走云端） |
| 同一版本失败的 Actions 明确重试，或确认标签已推送但没有发布运行时补发一次 | `.\release.ps1 -CI -Retry` |
| 调整本地等待时间（超时不会取消云端任务） | `.\release.ps1 -CI -TimeoutMinutes 120` |

**关于本地极速发布与云端 Actions**：仓库为公开仓库，不使用 self-hosted runner。双击 `release.bat` 或执行 `.\release.ps1` 默认直接复用本机 `src-tauri/target/release` 热编译并签名，**先在本地通过安装包与签名校验，再原子推送 `main` 与 `vX.Y.Z` 标签**，最后复用与 CI 完全相同的草稿上传 → 按 ID 回读校验 → 正式公开流程。为避免推送标签后云端重复跑 11 分钟构建，`.github/workflows/release.yml` 已改为仅 `workflow_dispatch` 触发（保留作跨设备备用 CI，需要时传 `-CI`）。

同一个已准备/发布的版本在 HEAD 不变时会继续核验，而不会再递增版本或重复推送；继续提交新代码后才创建下一版本。若脚本在本地版本提交前中止，保留原文件状态请先人工检查，不能用 reset 或强推覆盖历史。已有不同内容的同名未发布草稿（例如上次上传部分资源，重新构建的字节已改变）时脚本保留草稿并拒绝覆盖；在 GitHub 审阅该草稿及失败记录，必要时由所有者明确处理草稿，之后以 `-Retry` 恢复。已正式公开的同名 Release 不在自动覆盖/删除范围内。

### 手动 Actions 和故障排查

- 仅验证构建时，可在 Actions → Windows release 选 main，保持默认 `publish=false`；成功后可下载显式标注 Build only 的 Actions artifact，**不会发布版本或更新 latest**。若选择 `publish=true` 却没有匹配的版本 tag，CI 在构建开始前明确报错；一键正式发布不要同时手动触发。
- 看到草稿链接中的 `untagged-…` 并不表示签名包构建失败。GitHub 对草稿的按标签/列表查询可能暂时不可见。CI 使用创建响应中的数字 Release ID 访问同一个草稿，按资产 ID 下载核验，最后才公开；短暂 404 只重试读取，绝不盲目重复创建或覆盖。正式版本须再次通过公开标签和 latest 检查。
- 若动作在发布步骤出现 HTTP 403 / Resource not accessible by integration，请检查仓库 Actions 的 Workflow permissions 和本工作流已有的 `permissions: contents: write`。脚本会停在失败运行，不会换用个人 token 绕过权限。若密钥缺失或公钥不匹配，CI 拒绝公开更新。
- 发布脚本离线回归：`python -m unittest discover -s scripts/release -p test_release.py -v`。测试用临时本地裸 Git 仓库及模拟 GitHub 响应检查版本隔离、原子推送、重复执行、失败恢复、CI 身份与签名清单；不会向真实仓库推送。可独立编译签名验证器：`cargo check --offline --locked --manifest-path scripts/release/verify-signature/Cargo.toml`（已有依赖缓存时）。

非发布的本地静态验证用根目录 start-static.ps1（可加 -Build），不会自动推送构建或结束正在运行的 FileLane；它不同于 GitHub 签名安装包，也不会自行验证线上更新。用户未要求发布时，文档整理或开发阶段的本地提交不触发新的版本与构建更新。

Actions 使用仓库密钥 TAURI_SIGNING_PRIVATE_KEY。请离线备份对应私钥，不要提交到 Git。丢失私钥后，旧客户端无法验证用新密钥签名的包。Tauri 更新签名与 Windows Authenticode 证书相互独立。
