# 功能扩展安装清单：隔离与人工恢复

适用文件：FileLane **配置目录**下的 `extensions-v1/installed.json`。这里只记录独立功能扩展的安装版本、启用状态和包摘要；不是程序插件配置。旧版 v1 数组无需迁移。

| 情形 | 设置 → 功能扩展中的行为 |
|---|---|
| 首次启动，清单不存在 | 正常显示待安装；不会自动启用任何包。 |
| 数组中一条记录损坏/未知版本或未知字段 | 原条目不参与启动。其他正常条目仍可管理；编写其他记录时原条目内容与相对次序保留。 |
| 同一 ID 有多条（包括可识别 ID 的损坏条目） | 整组隔离，不猜哪条正确，也不能用同 ID 的 ZIP 静默替换。 |
| 清单截断、不是数组、大于 4 MiB 或无权读取 | 安装管理以只读模式启动，显示提示，不能写回空数组。不会从包目录猜测启用状态。 |
| 另一个 FileLane 实例已更改清单 | 旧实例拒绝覆盖，请重启后重试。 |
| 升级包无效、同版本内容不同、降级或索引提交失败 | 旧清单/包和运行状态不因这次失败而变；新版仅在验证和提交成功后接管，默认禁用。 |

**需要人工修复时**：先关闭各个 FileLane 实例，备份整份 `extensions-v1`（不要删除损坏证据）。如果是比本机新的清单结构，先尝试用对应版本的 FileLane 打开。否则核对原文件与 `installed.previous.json`：它是最近一次修改前可完整识别的清单字节，只保留一份，不一定存在，不会由半损坏的清单覆盖。确认后再修复或手工恢复，重新启动并核对「已安装扩展」和「已启用」；界面刷新按钮不是磁盘修复。该备份仅含**清单**，不包含旧包文件，不能当作完整版本回滚：缺包时需重新安装对应可信 ZIP。请勿把清单直接清空来“修复”。

**验收入口**（项目根目录，不使用真实安装目录）：

```powershell
Push-Location src-tauri
cargo test --locked --offline --lib plugins::extension_host::installed_index::tests -- --test-threads=1
Pop-Location
bun x vitest run src/plugins/feature-extension-host/logic/service.test.ts src/plugins/feature-extension-host/components/ExtensionSettings.recovery.test.tsx
```

临时目录故障注入包括：较新结构与未知超大数字保留、重复 ID 隔离、单条故障下管理相邻扩展、整份异常仍可调用真实 LIST 且禁写、双实例锁/快照冲突、提交失败保留旧版。测试用的包默认禁用，不执行示例可执行文件。实际 Worker 的 Windows 超时/停用边界沿用 `tests/extension_host_runtime.rs::timed_out_and_disabled_workers_release_processes`：独立临时 Worker，需要非管理员身份和 rustc，应单独显式运行，不把默认忽略视为通过。
