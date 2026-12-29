# 系统 QuickLook 预览

**现行（0.1.3）**。FileLane 的正常文件浏览（含物理文件夹聚焦浮层）、独立画布文件节点和文件夹内部单选真实文件均请求 Windows 已安装的经典 QuickLook（QL-Win）。默认快捷键 Space；浏览与全局画布选择的快捷入口可在设置中更改为 F3 或禁用，0.1.3 文件夹内容区的局部快捷入口专门处理 Space。同一文件再次按键发送 Toggle 请求。外部 QuickLook 是否实际关闭取决于对应软件，不保证每次都关闭。画布没有可预览的单选真实文件时，空格保留画布原交互。输入框、组合键、重复按键、多个文件及非真实文件不会误触发系统预览。

显式内置图片/文件查看、双击或适用 Enter 预览与虚拟内容查看仍保留，不再充当系统 QuickLook 不可用时的隐式替代。项目库的归档文件提取和「Quick Look 预览」使用独立的 FileLane 内置通道，不等同于 Windows 系统快捷键。

实现参考 FileLane 固定的 RustyFiles 上游提交 `f64254b4266e63ea3f983492613996b239dc37a7` 中 `crates/rf-app/src/quicklook.rs`，沿用其 `rf_win::dock::startuser::current_sid` 和 `rf_win::editors::registered_program`。通过本地当前用户 SID 命名管道发送独立的 Toggle 消息；发送前核验当前 Windows 用户以及 `QuickLook.exe` 接收进程，并禁止服务端使用 FileLane 更高权限的令牌。未找到已安装的经典 QuickLook 或无法连接时，只显示错误提示，不安装、不开启内置窗口。

普通 FileLane 可以启动已正常安装的 QuickLook（固定桌面路径、注册的安装位置或固定 Microsoft Store 应用）。管理员 FileLane 不会直接启动可能继承管理员权限的 QuickLook；请先在 Windows 中正常打开 QuickLook，之后按空格预览。仅连接现有同账户进程。

## 定向验证

后端：`cargo test --offline --manifest-path src-tauri/Cargo.toml --lib core::system_quicklook -- --test-threads=1`。前端：`bun run test:web src/plugins/ui-quicklook/logic/hotkey.test.ts`，以及文件浏览/文件夹网格相关测试。实际 Windows 场景见 [最新验收与复测入口](ADMIN_WORKBENCH_INTERACTION_ACCEPTANCE.md)。实际软件验证仅用临时合成文件、已有可信 QuickLook，不打开用户真实项目内容或自动安装应用。IPC 的 `sent: true` 只证明正确通道接受了本次消息，不证明外部窗口一定渲染或关闭。0.1.3 的真实测试四种入口均验证打开，独立节点的再次 Toggle 实际关闭，另三种请求接收后窗口仍可见，不能把这写成全部关闭成功。
