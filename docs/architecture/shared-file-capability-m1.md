# M1-A/C 共享校验、只读报告和显式媒体预览 - 实施验收

适用：[第5项业务能力迁移规划](business-plugin-migration-plan.md)。本阶段是入口/能力对齐，不搬走内置 Windows 文件工具、重写解码或新增重复扩展；通过现有 Cordis 贡献、共享组件、原生桥及受控 Worker 执行。

## 使用方式及边界

- 在真实普通文件的右键菜单选 **多算法文件校验（FileLane 内置）**，打开现有文件工具的校验操作，点击运行得到原来的 SHA-256 / SHA-512 / CRC32。原生 FileTools 页仍保留此操作；进度查询和取消复用原 FS_TOOLS job，未改 Rust 算法和真实路径校验。此入口仅显示原生校验和符合选区的扩展报告，不另外提供未经当前上下文确认的写入操作。
- 已安装且启用了 File Integrity 或 Text Lens 后，同一共享菜单和适用的文件工具面板显示该包实际声明的 SHA256、文本统计等。它们仍使用原来的报告面板和原生 Worker。完整选区必须符合能力条件，不自动忽略离线、非普通文件、混选格式或复制限额。内置校验保留原路径机制而非复制上限；超过 512MiB 或 16 文件仍可使用内置校验。该说法是入口保证，实际大文件 I/O 性能没有本阶段实测。
- 静态预览提供方（例如原有 SVG、PNM、WAV）可从已有共享文件菜单选择 **扩展预览**，宿主使用当前有效 provider、版本、真实路径和修订打开现有浮动查看组件。加载失败明确提示并保留原文件及原来的打开/预览操作。3D 的「查看 3D 模型」与原有查看窗口仍保持；系统 QuickLook 和双击规则未改。禁用/替换提供方关闭旧浮窗，旧异步回传不显示。
- 小型媒体普通快速预览仍走现有 FileBrowserThumb/后端缓存/提供方。没有修改原生选择优先级：既有 SVG 扩展 priority 比内置高，历史行为保留。新 report-only 能力不会抢缩略提供方。浏览中的原生音频/视频播放器不再被静态波形图替换，用户可以显式打开波形；没有伪称所有未来冲突媒体 provider 或全部预览环境的优先级均已统一。
- 真实文件路径仍由现有 FileContextMenu / file-tool selection 提供，不把虚拟节点、离线占位、目录、Blob 或网页地址交给独立 Worker。现有系统路径与共享视图未新增组件副本。

## 实现所有权

| 变化 | 所在文件 |
|---|---|
| 原有 UIService FileToolSlot 的宿主本机选区策略 | [ui.service](../../src/core/services/ui.service.ts)、[fileExtensionActions](../../src/core/file-tools/fileExtensionActions.ts)、[ExtensionToolActions](../../src/core/file-tools/ExtensionToolActions.tsx) |
| 复用前端文件工具的 core root 入口，原生业务实现保持不变 | [NativeHashToolHost](../../src/core/file-tools/NativeHashToolHost.tsx)、[FileTools](../../src/core/file-tools/FileTools.tsx)、[GlobalLayers](../../src/core/shell/WorkspaceScope.tsx) |
| 现有媒体子作用域的显式静态预览入口 | [AssetMediaService](../../src/core/services/assetMedia.service.ts)、[mediaChild](../../src/plugins/feature-extension-host/logic/mediaChild.ts)、[InteractiveFilePreviewAction](../../src/core/file-tools/InteractiveFilePreviewAction.tsx) |
| 复用模型浮窗而不改变 3D 和 QuickLook | [FileModelPreviewPanel](../../src/plugins/feature-extension-host/components/FileModelPreviewPanel.tsx)、[ExtensionPreview](../../src/plugins/feature-extension-host/components/ExtensionPreview.tsx)、[BrowserPreviewPanel](../../src/core/browser-workspace/components/BrowserPreviewPanel.tsx) |

## 已执行的定向回归

在 FileLane 根目录运行：

```powershell
bun x vitest run src/core/__tests__/shared-file-capabilities.test.tsx
bun x vitest run src/core/__tests__/file-tools.test.tsx src/core/file-tools/InteractiveFilePreviewAction.test.tsx src/plugins/feature-extension-host/logic/service.test.ts
bun run typecheck
bun run guard:plugins
```

本阶段新增 [shared-file-capabilities.test.tsx](../../src/core/__tests__/shared-file-capabilities.test.tsx) 6/6，含：

1. 同一共享工具槽提供三算法原生校验和独立 SHA256，模拟 600MiB / 17 文件选区，原生不被复制限额拦截，旧工具页不重复内置入口。
2. SVG/WAV 静态选择、已用宿主浮窗、提供方停用后浮窗和入口撤销。
3. 音频仍有原播放器，不因启用波形包自动换成静态图片。
4. 实际 BrowserWorkspace 文件右键，原生校验使用同一 job 的 hash/status/cancel，取消信息可见。
5. 真实 Cordis 动态子贡献的 File Integrity / Text Lens 各执行一次，混选及离线路径不会暗中执行子集，不重复启动。
6. 无效不受信任预览 URL 被拒绝，浮窗显示失败且不回显图片。

完整四文件最终 24/24（已包含新增六例，不相加）；前端守卫 98/98，TypeScript 通过。上述为真实 React/Cordis 组件、共享菜单、mock IPC 的前端测试。真实 Windows EXE 媒体、原生 Worker 输出、四工作区完整串联及物理设备 I/O 由同轮独立验收记录；本节不把模拟任务值当作实际文件 SHA 或真实解码速度。未读写用户真实文件、设置、扩展目录，无推送。
