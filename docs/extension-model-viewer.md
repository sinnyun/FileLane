# 功能扩展：三维模型预览（协议 3 / 4）

## 使用

先使用包含协议 4 的新版 FileLane 主程序，再打开 **设置 → 功能扩展** 安装或更新并启用仓库中的「3D 模型查看与缩略图」。扩展 1.0.0 的旧协议 3 网格仍兼容；1.1.0 丰富材质需要新版主程序。

安装包本身是独立的 Rust 扩展（仓库 `sinnyun/FileLane-Extensions` 的 `extensions/model-preview`），不是主程序内定死的模型格式。启用之后，扩展声明的模型格式使用相同的文件缩略图管线；浏览工作区、资产库和画布仍共用原本注册的缩略图能力。原来的文件浏览器和 QuickLook 系统调用不被重新实现。

在支持共享预览能力的详情和大图查看入口，可以查看真正的三维网格，旋转、缩放和重置视角。FileLane 已注册的统一查看组件在协议 4 下按需加载 Three.js 的标准材质查看；模型资源加载完毕后不需要每次鼠标移动都重新启动扩展 worker，可切换到独立 worker 的「原生材质图」。WebGL 不可用或网格提取失败可回退到通常的 PNG 预览。

当前模型扩展范围：

- OBJ、STL（ASCII / 二进制）、GLB（静态）、自包含 glTF（嵌入缓冲），以及 Assimp 导入的 FBX、3DS、DAE、PLY；这些是静态网格查看，不承诺所有版本/模型特性均可导入。
- 新版本用 Assimp 导入模型（Rust 绑定），three-d 生成专业材质光照缩略图；协议 4 将内嵌基色贴图、UV、基本材质色、金属度和粗糙度交给 FileLane 的 Three.js 交互材质查看。保留协议 3 的普通彩色几何查看；即使使用标准 PBR 材质，也不保证完全还原 DCC 软件的所有光照及着色模型。
- 原始材质外链和纹理不会从其他文件位置或网络读取，glTF 外部缓冲必须先导出为 GLB 或嵌入缓冲；静态查看不含动画、骨骼、全部 PBR 通道或完全透明材质表现。Assimp 使用只含待查看文件的受限内存文件系统，不自动打开 sidecar 文件。
- 模型扩展输入上限 48 MiB、三角形输出上限 250,000；超过约束给出受控错误，不自动转换源文件。打开模型只读；不保存变形或修改原始文件。

## 通用宿主接口

V1 媒体缩略图、V1 普通预览 PNG、V2 报告与 V3 普通模型网格保持兼容。已经支持的能力不必修改包。希望输出有纹理三维网格的扩展在 manifest 里声明：

```json
{
  "worker": {"entry": "bin/worker.exe", "protocolVersion": 4},
  "capabilities": [
    {"kind": "thumbnail", "extensions": ["example"]},
    {"kind": "preview", "previewMode": "mesh", "extensions": ["example"]}
  ]
}
```

运行时调用原有 `preview` 仍返回 PNG；三维能力另按已选择的同一个 preview provider 发起单次私有工作目录请求：

```json
{
  "protocolVersion": 4,
  "operation": "model",
  "path": "<私有只读输入副本，保留格式后缀>",
  "outputPath": "<私有目录的 output.flmesh>"
}
```

成功回包仍为 `{"ok":true}`。宿主按声明协议严格选择 FLMESH01（3）或 FLMESH02（4）；二者都是有限的纯数值二进制，**不是 JavaScript、HTML、任意 glTF URI 或直接文件路径**。协议 3：

- 8 字节魔数 ASCII `FLMESH01`；之后 4 字节 little-endian u32，三角形数 1..250000。
- 每个三角形三个顶点；每顶点 28 字节：XYZ float32 little-endian、单位法线 XYZ float32 little-endian，最后 RGBA 的四个字节且 alpha=255。
- 坐标均有限，在 [-1,1]；围绕模型包围盒中心做等比归一化。法线有限、长度允许 0.90–1.10 的公差。
- 文件长度必须精确等于 `12 + triangleCount * 84`，上限 21,000,012 字节。

协议 4 的 FLMESH02：

- 24 字节头部：8 字节魔数 `FLMESH02`；其后依次为 LE u32 三角形数量 1..250000、材质数量 1..128、纹理数量 0..32、保留值 0。
- 每个材质 24 字节：LE u32 首三角形索引与三角形数（连续非空，完整分区）、纹理索引（或 u32::MAX 无纹理）、LE float32 金属度与粗糙度（0..1）、末尾 RGBA8 基色（A=255）。
- 顶点按材质顺序排列；每顶点 36 字节，保留 V3 的 XYZ 和法线规则，再添加 LE f32 UV（有限，绝对值≤8192；U 右、V 下；重复映射），末尾 RGBA8 顶点色（A=255）。
- 几何后依次存放纹理数据：每纹理 LE u32 宽高（1..2048），接 `宽×高×4` 个原始 RGBA texels。无压缩、外链或路径；顶层总纹理数据≤32 MiB，全部载荷≤64 MiB。交互端基色 × 顶点色 × 基色贴图，并利用金属度/粗糙度做实时着色；当前为不透明网格。

宿主检查整个数据、用户输入限制、运行时状态和源文件 revision 后才会写入缓存。WebView 收到的是固定 64 位小写十六进制文件名 token（`.flmesh`）；通过专门的 `model://`（Windows WebView2 为 `http://model.localhost/`）协议读取已验证缓存，绝对路径、目录穿越和其他来源请求均拒绝。不扩大全局文件资产协议的网络读取权限。每次改变源文件或安装新的扩展版本会换缓存键。磁盘缓存限额 128MiB，回收仅针对宿主生成的模型文件名。

后端复用 Cordis 的实际启停与 Job worker（15 秒超时；协议 4 的 worker 进程另有 Windows Job 提交内存上限 768 MiB），使用 foreground 任务许可和可取消请求。未授权启用的包不能运行。像其他 native 扩展一样，仅启用受信来源，当前普通 Windows 用户权限运行，非系统级隔离沙箱。

## 定向复测（Windows）

在 FileLane 主仓库 `src-tauri`，非管理员 PowerShell：

```powershell
cargo test --offline --lib plugins::extension_host::model
$env:FILELANE_MODEL_TEST_ZIP = 'F:\AI\geren\FileLane-Extensions\dist\model-preview\io.filelane.extensions.model-preview-1.1.0-windows-x86_64.zip'
cargo test --offline --test extension_model_runtime -- --ignored --nocapture --test-threads=1
```

### 1.1.0 实测结果（Windows，隔离配置）

- 独立扩展本地验证 ZIP：SHA-256 `d9f89e96988e735792b07bf0158a78dceee38eb6a336d1778e9c4f6e00cf4e8f`，5,613,876 字节；通过程序正常安装 IPC，测试中显式启用，**不**安装或启用用户真实配置。旧版 1.0.0 正式 ZIP 则用同一新版宿主验证 V3 向后兼容。
- Rust 协议及安全边界 5/5，通过 OS 实际 worker 的超时与取消回收、旧 V3 官方包全链路回归、新 V4 八格式真实加载与内嵌材质测试各一项。
- OBJ、STL、内嵌 glTF、GLB、FBX ASCII、3DS 二进制、DAE、PLY ASCII 的小型合成模型：冷模型提取（包括独立进程启动、包摘要核验）735–808ms，缓存命中 3–4ms。旧 V3 同类四格式冷 256–322ms、热 4–6ms，故新版更完整的模型导入和本地驱动渲染存在冷启动成本，复用缓存仍是必要优化。这些是小型模型的测量，不能代表所有复杂资产。
- 真实 V4 内嵌贴图：1 个四彩图像、1 个材质，金属度 0.25／粗糙度 0.7 正确进入 FLMESH02；原生 three-d 实际渲染 512×512 PNG 显示红、黄、蓝、绿四个区域。现存有效绝对路径外部缓冲被拒绝；OBJ 引用存在和不存在的外部 MTL 时导入结果一致；源文件保持不变。
- UI 使用真实浏览器 Three.js/PBR 测试与模拟 IPC，后端使用真实生产 kernel/IPC 与实际 native worker；未将二者冒充物理桌面/真实用户文件的完整端到端测试。

更新扩展仍须用户点击「安装/更新」并明确重新启用；不静默激活。已经安装旧宿主的用户先升级 FileLane 主程序，再安装 1.1.0。仅受信扩展包可用。发布的远端 ZIP 可能由独立 CI 构建，按正式目录对应 SHA 核对，不要求与本地编译包同一摘要。

### 1.1.1 小缩略图加速候选版：实际宿主 A/B

不改协议 4。仅在普通 thumbnail 请求中，宽高均≤256、三角形≤100000、材质≤16、总解码纹理≤4 MiB 的模型优先 WARP；大型缩略图、复杂模型及 PNG 材质预览保留硬件优先并受原有回退策略控制。

此次为独立本地 1.1.0 基线与自适应 renderer 候选 EXE（临时封装 manifest 版本 1.1.1，非正式发布包）的比较；用户配置未改动。相同的合成 `sample.obj` 做 8 个不同源路径，每版本、每 LOD 各 8 次实际冷生成和立即重复缓存命中（32 冷 + 32 热）。计时从生产 `thumb:request-batch` 发起至真实 `thumb:batch-ready`，包括 worker、校验、排队和事件合并。

| 缩略图 | 基线冷中位 | 候选冷中位 | 基线→候选 P95 | 热缓存中位 |
|---|---:|---:|---:|---:|
| LOD0／64 px | 1091.83 ms | 912.73 ms（−16.4%） | 1175.68 → 976.76 ms | 44.82 → 45.10 ms |
| LOD1／256 px | 1123.29 ms | 925.24 ms（−17.6%） | 1286.00 → 964.99 ms | 48.55 → 42.87 ms |

所有图片均实际加载为对应尺寸 PNG。相同来源、LOD、版本缓存路径/文件 SHA-256/mtime 保持，切换扩展版本则缓存键不同；更新仍先禁用后明确启用，降级无效，原始文件不变。测试 1/1 通过，42.06 秒。完整原始样本及包校验值见 [extension-model-thumbnail-tier-benchmark.json](extension-model-thumbnail-tier-benchmark.json)。这里不把宿主小文件冷响应等同整个资产库吞吐量，不推断未测试机型或大型模型。

### 1.1.0／1.1.1 正式 GitHub 包独立再次验收

正式目录已更新至 1.1.1。实际匿名回下载并核对正式目录：

- [1.1.0](https://github.com/sinnyun/FileLane-Extensions/releases/tag/model-preview-v1.1.0)：5,585,129 B，SHA-256 `6a8571b9b3096a33ed39bc925ae2d50ce25aa11a710e6dda215f43cdf74d5abc`。
- [1.1.1](https://github.com/sinnyun/FileLane-Extensions/releases/tag/model-preview-v1.1.1)：5,580,498 B，SHA-256 `f58da01ee579a7e151af4db081094c348b70bf3ddd49e486c58c448ac9fa43ba`。

正式 1.1.0 确认实际生产宿主安装后八种格式和真实嵌入贴图、外部文件访问限制、实际浏览/画布缩略图和资产库 WebP 均通过（2/2，6.57s + 30.23s）。同一已编译宿主再次比较两个正式 ZIP，未重新构建或触及用户配置；32 次冷生成和 32 次真实重复命中全部通过（1/1，43.10s）。

| 缩略图 | 正式 1.1.0 冷中位 | 正式 1.1.1 冷中位 | P95 变化 | 热缓存中位 |
|---|---:|---:|---:|---:|
| LOD0／64 px | 1104.72 ms | 913.64 ms（−17.3%） | 1249.78 → 1135.32 ms | 44.59 → 44.91 ms |
| LOD1／256 px | 1100.70 ms | 982.37 ms（−10.8%） | 1166.93 → 1142.04 ms | 43.32 → 43.70 ms |

经过正式更新仍确认需要再次明确启用、按版本隔离缓存、同缓存命中不重写、不能回退原版本，源文件未被修改。以这次正式包测试结果为发布验收数据，保留上方候选版数据用于历史比较。[正式包完整逐次样本及校验记录](extension-model-thumbnail-tier-official-benchmark.json)。

复测无需完整项目回归，使用任意独立正式/候选验收 ZIP：

```powershell
$env:FILELANE_MODEL_BASELINE_ZIP = '<1.1.0 ZIP 绝对路径>'
$env:FILELANE_MODEL_UPDATE_ZIP = '<1.1.1 ZIP 绝对路径>'
$env:FILELANE_MODEL_BENCH_SOURCE = 'F:\AI\geren\FileLane-Extensions\extensions\model-preview\sample.obj'
cargo test --offline --test extension_model_thumbnail_tier model_thumbnail_version_switch_cache_benchmark -- --ignored --nocapture
```

该集成测试通过与主程序相同的 headless Cordis kernel、BridgeRegistry 与旧媒体服务，用临时配置及多个原创模型实测 PNG、mesh、V2 检查器、普通文件网格/画布共享批量缩略图、资产库 WebP、缓存复用/损坏重建、源变化及停用，并检查真实内嵌 RGBA 材质与合法的外部现存文件仍无法访问。可选环境变量 `FILELANE_MODEL_EXTRA_FIXTURES` 指向独立扩展仓库 `fixtures.py::make_extra_formats` 生成的四份测试文件目录，扩展真实宿主覆盖至 FBX/3DS/DAE/PLY。额外生成专用测试 worker 验证坏 mesh、超时/取消、进程回收。它不进入真实桌面、修改真实项目数据或安装到个人配置。WebView 交互和真实视角效果由独立浏览器定向测试覆盖。
