# 功能扩展：三维模型预览（协议 3）

## 使用

先使用包含协议 3 的新版 FileLane 主程序，再打开 **设置 → 功能扩展** 安装并启用仓库中的「3D 模型查看与缩略图」。旧版主程序不接受协议 3 的安装包。

安装包本身是独立的 Rust 扩展（仓库 `sinnyun/FileLane-Extensions` 的 `extensions/model-preview`），不是主程序内定死的模型格式。启用之后，OBJ、STL、GLB 与内嵌数据的 glTF 使用相同的文件缩略图管线；浏览工作区、资产库和画布仍共用原本注册的缩略图能力。原来的文件浏览器和 QuickLook 系统调用不被重新实现。

在支持共享预览能力的详情和大图查看入口，可以查看真正的三维网格，旋转、缩放和重置视角。GPU 交互由 FileLane 已注册的统一查看组件负责，模型资源加载完毕后不需要每次鼠标移动都重新启动扩展 worker。WebGL 不可用或网格提取失败可回退到通常的 PNG 预览。

当前模型扩展范围：

- OBJ（UTF-8，三角化），STL（ASCII / 二进制），GLB（静态），自包含 glTF（嵌入缓冲）。
- 真实模型几何、基本材质/顶点色、光照缩略图；不声称完整 DCC 渲染一致性。
- 原始材质外链和纹理不会从其他文件位置或网络读取，glTF 外部缓冲必须先导出为 GLB 或嵌入缓冲；静态查看不含动画、骨骼、透明材质/贴图完整呈现。
- 模型扩展输入上限 48 MiB、三角形输出上限 250,000；超过约束给出受控错误，不自动转换源文件。打开模型只读；不保存变形或修改原始文件。

## 通用宿主接口

V1 媒体缩略图、V1 普通预览 PNG 与 V2 报告流程保持兼容。已经支持的能力不必修改包。希望输出三维网格的扩展在 manifest 里声明：

```json
{
  "worker": {"entry": "bin/worker.exe", "protocolVersion": 3},
  "capabilities": [
    {"kind": "thumbnail", "extensions": ["example"]},
    {"kind": "preview", "previewMode": "mesh", "extensions": ["example"]}
  ]
}
```

运行时调用原有 `preview` 仍返回 PNG；三维能力另按已选择的同一个 preview provider 发起单次私有工作目录请求：

```json
{
  "protocolVersion": 3,
  "operation": "model",
  "path": "<私有只读输入副本，保留格式后缀>",
  "outputPath": "<私有目录的 output.flmesh>"
}
```

成功回包仍为 `{"ok":true}`。输出是有限的 FLMESH01 二进制，**不是 JavaScript、HTML、任意 glTF URI 或直接文件路径**：

- 8 字节魔数 ASCII `FLMESH01`；之后 4 字节 little-endian u32，三角形数 1..250000。
- 每个三角形三个顶点；每顶点 28 字节：XYZ float32 little-endian、单位法线 XYZ float32 little-endian，最后 RGBA 的四个字节且 alpha=255。
- 坐标均有限，在 [-1,1]；围绕模型包围盒中心做等比归一化。法线有限、长度允许 0.90–1.10 的公差。
- 文件长度必须精确等于 `12 + triangleCount * 84`，上限 21,000,012 字节。

宿主检查整个数据、用户输入限制、运行时状态和源文件 revision 后才会写入缓存。WebView 收到的是固定 64 位小写十六进制文件名 token（`.flmesh`）；通过专门的 `model://`（Windows WebView2 为 `http://model.localhost/`）协议读取已验证缓存，绝对路径、目录穿越和其他来源请求均拒绝。不扩大全局文件资产协议的网络读取权限。每次改变源文件或安装新的扩展版本会换缓存键。磁盘缓存限额 128MiB，回收仅针对宿主生成的模型文件名。

后端复用 Cordis 的实际启停与 Job worker（15 秒超时），使用 foreground 任务许可和可取消请求。未授权启用的包不能运行。像其他 native 扩展一样，仅启用受信来源，当前普通 Windows 用户权限运行，非系统级隔离沙箱。

## 定向复测（Windows）

在 FileLane 主仓库 `src-tauri`，非管理员 PowerShell：

```powershell
cargo test --offline --lib plugins::extension_host::model::tests
$env:FILELANE_MODEL_TEST_ZIP = 'F:\AI\geren\FileLane-Extensions\dist\model-preview\io.filelane.extensions.model-preview-1.0.0-windows-x86_64.zip'
cargo test --offline --test extension_model_runtime -- --ignored --nocapture --test-threads=1
```

该集成测试通过与主程序相同的 headless Cordis kernel、BridgeRegistry 与旧媒体服务，用临时配置及多个原创模型实测四格式的 PNG、mesh、V2 检查器、普通文件网格/画布共享批量缩略图、资产库 WebP、缓存复用/损坏重建、源变化及停用。额外生成专用测试 worker 验证坏 mesh、超时/取消、进程回收。它不进入真实桌面、修改真实项目数据或安装到个人配置。WebView 交互和真实视角效果由独立浏览器定向测试覆盖。
