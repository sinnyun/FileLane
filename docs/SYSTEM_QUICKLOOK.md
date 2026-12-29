# 系统 QuickLook 预览

FileLane 的文件浏览、独立画布文件节点和文件夹内部单选文件均使用 Windows 已安装的经典 QuickLook（QL-Win）。按空格打开、同一文件再次按空格关闭预览；画布没有可预览的单选真实文件时，空格保留画布原交互。输入框、组合键、重复按键、多个文件及非真实文件不会触发第二次系统预览。

本次保留了显式的内置图片查看与虚拟内容查看功能，它们不再充当系统 QuickLook 不可用时的隐式替代。

实现参考 FileLane 固定的 RustyFiles 上游提交 `f64254b4266e63ea3f983492613996b239dc37a7` 中 `crates/rf-app/src/quicklook.rs`，沿用其 `rf_win::dock::startuser::current_sid` 和 `rf_win::editors::registered_program`。通过本地当前用户 SID 命名管道发送独立的 Toggle 消息；发送前核验当前 Windows 用户以及 `QuickLook.exe` 接收进程，并禁止服务端使用 FileLane 更高权限的令牌。未找到已安装的经典 QuickLook 或无法连接时，只显示错误提示，不安装、不开启内置窗口。

普通 FileLane 可以启动已正常安装的 QuickLook（固定桌面路径、注册的安装位置或固定 Microsoft Store 应用）。管理员 FileLane 不会直接启动可能继承管理员权限的 QuickLook；请先在 Windows 中正常打开 QuickLook，之后按空格预览。仅连接现有同账户进程。

## 定向验证

后端：`cargo test --offline --manifest-path src-tauri/Cargo.toml --lib core::system_quicklook -- --test-threads=1`。前端：`bun x vitest run src/plugins/ui-quicklook/logic/hotkey.test.ts`，以及文件浏览/文件夹网格已有相关测试。Windows 实际软件验证应仅使用临时合成文件，不打开用户真实项目内容。IPC 的 `sent: true` 只证明正确的 QuickLook 通道接受了本次消息，并不证明特定格式的查看器已经成功渲染。
