# 通用交互模型预览界面专项验收（V3 基线）

V4 的真实纹理材质扩展及 Three.js 实时预览见 [后续专项验收](../model-textured-frontend/README.md)。

启用声明 V3 `previewMode: "mesh"` 的独立扩展后，浏览文件视图和资产详情选中适配格式即可预览。打开已有资产 Lightbox 或小预览中的「打开大型模型预览」，可放大查看；画布单选真实文件节点可在检查器看到同样的预览。拖动旋转、滚轮和 +/- 缩放、恢复视角；聚焦模型也可以用方向键、+/-、Home，Escape 仍关闭大预览。原生文件拖出按钮、系统预览和默认程序打开不变。

宿主只读取原生验证后的 FLMESH01 几何缓存（最多 250,000 三角形 / 21,000,012 字节），通过受限本地模型协议的十六进制缓存标识拉取；不读取原模型的脚本、HTML 或资源 URL。WebGL 每个视图在加载后上传一次交错顶点缓冲区，旋转缩放只修改视角并按事件重绘。缩略卡片仍使用共用 PNG 路径，不为每张卡片加载三维数据。大预览共用小预览的已读取几何；旧版非交互扩展不受影响。读取失败、格式校验错误或 WebGL 不可用时回退 PNG（若静态渲染也失败，保留原文件预览/图标）。切换选区或卸载取消未完成读取，不显示陈旧结果。

## 如何重测

在项目根目录运行：

```powershell
bun run typecheck
bunx --no-install vitest run src/plugins/feature-extension-host/logic/modelMesh.test.ts src/plugins/feature-extension-host/logic/service.test.ts src/plugins/feature-extension-host/logic/repository.test.ts src/plugins/feature-extension-host/logic/backgroundJobs.test.ts
bun run guard:plugins
python -B scripts/test-extension-model-browser.py
```

浏览器脚本使用独立 Vite 端口和实际无头 Chrome，以合成 FLMESH01、PNG 与 IPC 模拟原生端，8/8 场景通过；其中图片像素变化直接证明真实 WebGL 绘制、旋转、缩放及恢复，并非 DOM 占位图。测试未依赖或声称物理 GPU 硬件、真实桌面控制、GitHub 安装以及原生协议的执行结果（这些属于独立后端/实际打包验收）。`results.json` 为测试输出，`before.png`、`rotated.png`、`zoomed.png`、`reset.png` 为同一几何交互过程，其他图片为三个工作空间与大预览截图。
