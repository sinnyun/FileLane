# V4 真实纹理材质交互预览

功能扩展仍使用同一 Cordis 宿主、缩略图/预览入口、工作区检查器和悬浮浮层，不新增 3D 专用工作区。FLMESH01 旧扩展仍能使用其原有轻量预览。

## 使用方式

- 在 FileLane 的功能扩展中安装、启用声明 V4 mesh 预览的扩展，选中其支持的 3D 文件。
- 浏览、资产详情、选中的画布真实文件节点进入原来的预览区；资产 Lightbox 和「打开大型模型预览」使用同一查看器。
- 拖动旋转，滚轮与加减按钮缩放，恢复初始视角；方向键、+/-、Home 也可操作。
- 工具栏图片图标「查看原生材质图」切至扩展输出的三-d 原生 PNG（按需生成），可返回交互模型或放大。原生渲染失败会明确提示，并保留文件的既有静态回退。系统预览和外部程序打开不受影响。

## 边界与实现

V4 读取严格校验的 FLMESH02 数据：最多 250,000 三角形、128 个材质组、32 张 2048×2048 以内的 RGBA 纹理（总 ≤32MiB）、64MiB 整体输入。位置/法线/UV/材质大小与覆盖、纹理索引、长度、有限浮点和颜色均验证；不接受 URL、模型脚本、HTML、外部模型加载器或从几何内部再读取路径。原始模型解析与 PNG 生成仍由独立 Rust 扩展完成。原生 PNG 和实时三维有各自渲染环境，不能承诺相同像素。

实时查看按需加载本地锁定的 Three.js，使用 BufferGeometry、共享交织属性、MeshStandardMaterial、DataTexture、内置 RoomEnvironment 中性环境光；支持实际 base-color 纹理、材质基色、粗糙、金属度、顶点颜色，UV repeat，透明区域为 alpha cutout（非完整深度排序半透明）、非完整法线/发光/动画等 PBR 通道。没有 plugin JS 注入或外部 URL 下载。视角沿用现有宿主相机和按事件重绘机制。放大和交互→原生 PNG→交互不重复读取几何；只有用户切换至原生 PNG 时请求静态渲染。旧 FLMESH01 不会按需加载 Three.js。

## 复测命令

```powershell
bun run typecheck
bunx --no-install vitest run src/plugins/feature-extension-host/logic/modelMesh.test.ts src/plugins/feature-extension-host/logic/service.test.ts src/plugins/feature-extension-host/logic/repository.test.ts src/plugins/feature-extension-host/logic/backgroundJobs.test.ts
bun run guard:plugins
python -B scripts/test-extension-textured-model-browser.py
python -B scripts/test-extension-model-browser.py
```

浏览器验收使用实际 FileLane UI + 实际 Three.js/WebGL、合成纹理与模拟原生 IPC。真实渲染像素同时出现两种不同纹理主色；拖动/键盘相机、缩放、切换和原工作区集成，不重复召唤 Worker。截图显示合成测试模型，不是图形格式原生解析或实际三-d 生成质量的证据；后者由独立 Rust 扩展测试验证。
