# 设置 → 应用与工具管理：GitHub 软件

1. 在 GitHub 地址输入框粘贴公开仓库的 `owner/repo`、仓库 URL 或 `…/releases/tag/v1.2.3` 链接。带标签的链接会固定该版本；内置仓库直接用现有卡片，不需要重复添加。
2. 点软件卡片的 **选择发布安装包**。默认显示正式 Release（或该条目的固定版本），可输入其他已发布的标签；清空标签可查最新正式版。只能选择该仓库、该版本实际发布的相容 Windows EXE、MSI 或 ZIP，不会下载源码来冒充程序。文件名和大小可在下载前核对。
3. 选择一个发布包并下载。GitHub 提供 SHA-256 时会与实际文件比对；没有上游摘要时仅记录本地文件指纹，**不代表已验证发布者**。下载验证完之前不会出现安装入口，不会运行任何程序。断流、完整性检查失败或同名文件冲突均不会覆盖旧安装。
4. 在“已下载”里可定位下载文件；确认后才运行 Windows 安装向导，或解压/复制为托管便携版。普通 EXE 默认按安装程序处理；明确是独立便携 EXE，可在自定义条目将类型设为“便携单文件 EXE”。若 Windows 显示安全提示请自行审核。**打开安装向导不等于安装成功**。
5. 安装向导完成后刷新。不能从已知位置检测的，可“关联本地程序”选择安装后的主 EXE。托管便携版可启动、打开目录或移除；包缓存与旧版本不会连带删除。已检测的系统安装只打开 **Windows 卸载设置**，不替 Windows 静默卸载。解压新版本时不覆盖旧目录或另行配置的主程序。

## 边界与来源

- 仅公开 Releases；普通 Git 标签没有软件附件，私有库、GitHub Actions 构建产物、仅源码仓库不属于此流程。没有可用 Windows 安装包时应如实显示空列表。
- 以 [GitHub Releases REST API](https://docs.github.com/en/rest/releases/releases) 为准；[release assets](https://docs.github.com/en/rest/releases/assets) 支持直接响应或下载重定向。遇到 GitHub 匿名 API 配额用尽时，改读**同一公开仓库和标签的 GitHub Releases 网页附件列表**，不是第三方软件站；网页没有精确字节数时，待下载确认。若 GitHub 改变公开页格式则明确报错。不会从本机读取 GitHub 账号令牌。
- 设置了镜像时，二进制优先走 GitHub 官方源；只有官方返回了 SHA-256，才允许以设置的镜像作备用。元数据、发布包选择和预期摘要不以镜像为准。GitHub 工具安装与旧有的自定义直链/官方下载页入口相互独立。
- Windows 缓存置于存放目录的 `_installers/<软件标识>/<包标识>/`；每次便携安装在 `_portable/<软件标识>/` 中创建独立目录并保留 ZIP 伴随文件。下载缓存不可与已安装版本混用；更换存放目录后不会擅自移动旧文件。

## 开发者定向验证

- UI：`bunx --no-install vitest run src/plugins/__tests__/feature-app-manager.test.tsx`
- 常规离线单测：`cargo test --offline --manifest-path src-tauri/Cargo.toml --lib core::managed_apps`。使用本机环回 HTTP 夹具检查重定向/截断、临时 ZIP 检查解压和哈希，不安装外部程序。
- 可选真实网络：`cargo test --offline --manifest-path src-tauri/Cargo.toml --lib official_release_and_plain_text_digest -- --ignored --nocapture`。运行时需要网络；只读 PowerShell v7.5.3 的官方附件清单并下载校验文本 `hashes.sha256`，不下载/运行 EXE 或 MSI。
- `isolated_download_install_reopen_remove_preserves_unrelated_files` 测试只在独立测试进程运行；须将该进程的 `LOCALAPPDATA` 和 `FILELANE_TEST_PROFILE` 同时指向**同一个全新空临时目录**，不能指向真实用户配置。夹具 EXE 仅包含用于检测的头标记，无可执行代码；测试不会启动它。

2026-12-30 Windows 验收：前端 5/5；原生常规 12/12、隔离配置便携版安装/重新读取/升级保留旧目录/移除 1/1、官方发布页网络验收 1/1。匿名 REST 被限流后，程序从 PowerShell v7.5.3 官方发布页取得 24 个附件并识别其 x64 MSI；验证用的 5,258 字节纯文本清单与官方摘要一致。没有运行真实安装器，未发布 GitHub 构建。
