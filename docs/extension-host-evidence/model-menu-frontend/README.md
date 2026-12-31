# 统一文件菜单：查看 3D 模型

启用支持交互模型的功能扩展后，在浏览、资产库、画布实体文件节点、画布中的文件夹卡片或其他复用统一文件菜单的在线实体文件上右键，点击 **查看 3D 模型**。此入口不依赖右侧的属性/预览区。现有 **快速预览（Space）** 与 **默认程序打开（Enter）** 不变；Shift+右键选择系统经典菜单时仍为系统原生菜单。

仅单个真实、在线、当前已启用交互预览扩展支持的文件显示此项。多选（含多个节点指向同一文件）、普通文件、目录、离线记录、网页虚拟文件及禁用或卸载扩展均不提供入口。只读文件仍可查看；不写入原模型。

大窗口与原右侧预览中的放大按钮使用项目已有 `FloatingPanel` 底座，和设置面板相同的 HTML 模态方式，不创建新 Tauri/Windows 窗口或另造布局。直接拖动标题、八向调整边/角、关闭/ESC；关闭并再次打开保留通用位置和尺寸设置。模型可旋转、缩放、重置，并切换原生材质图。重复打开同文件同版只保留一个面板。同活动模型修订的侧栏和大窗复用原几何，暂停重复视口；最后一个消费者消失会取消未完成 Worker 请求和本地读取。扩展禁用、卸载、版本变更时生命周期主动撤回入口和已有大窗。

## 复测

在项目目录运行：

```powershell
bun run typecheck
bunx --no-install vitest run src/plugins/feature-extension-host/logic/interactivePreview.test.ts src/core/file-tools/InteractiveFilePreviewAction.test.tsx src/core/__tests__/shared-file-menu.test.tsx src/plugins/feature-extension-host/logic/service.test.ts src/plugins/feature-extension-host/logic/modelMesh.test.ts
bunx --no-install vitest run src/core/floating-panel/floating-panel.test.tsx
bun run guard:plugins
python -B scripts/test-extension-model-menu-browser.py
python -B scripts/test-extension-model-browser.py
python -B scripts/test-extension-textured-model-browser.py
```

界面脚本使用独立 Vite 与实际无头 Chrome/Three.js，模拟本地文件及原生 IPC，验证统一右键入口、关右栏时打开、关闭取消、相同几何共享、真实通用悬浮面板拖动/调整/复开位置尺寸、普通与离线多选、主工作区入口、禁用卸载。所有截图均是合成测试模型，没有读取、复制或上传用户模型。Windows 真实桌面中的鼠标操作未由此脚本验证。
