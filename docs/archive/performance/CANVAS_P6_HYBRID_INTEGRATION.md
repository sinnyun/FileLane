# FileLane 大画布混合渲染：正式合并记录

> **现行机制 + 冻结合并记录。** 混合渲染仍在现行 0.1.3 代码中，以下 production2 等帧率、哈希、测试过程只对应当时的候选和场景；后续交互与最新发布基线请看 [文档中心](README.md)。


> 日常开发及未来性能复测，请先看 [画布性能测试使用说明（快速入口、数据、原始结果及验收标准）](CANVAS_PERFORMANCE_TESTING.md)。
本次是用户明确批准在独立 V4b 原型之后启用到正常 FileLane 工作区。此前的历史实验数据与未通过项见 [空间原型记录](CANVAS_P6_SPATIAL_PROTOTYPE.md)，基础 P6 验收见 [CANVAS_P6.md](CANVAS_P6.md)。这些历史独立包仍可供对照，不代表当前正式路径。

## 启用与回滚

- 正常一键启动和正式 Vite/Tauri 构建选择同一默认混合渲染机制；没有额外画布、项目副本或数据模型。底层仍为原本的 React Flow。
- 原有「设置 → 项目画布」新增 **大画布混合渲染加速** 开关，默认开启。关闭立即恢复真实原生节点壳和原有命中机制、不删除节点或文件；偏好存于该应用用户配置。原先 Round13 的低倍率普通便签 CSS 简化可仍保留（它没有裁除原生外壳）。
- 开发者级完全禁用，在启动构建/开发服务的同一个 PowerShell 进程中设置 `$env:FILELANE_HYBRID='0'`，再启动/构建。它跳过整个 Vite mount seam，不只关闭绘制；已经构建的 exe 不会因后来设置这个构建环境变量而改变，应使用上面的运行时设置。用完可执行 `Remove-Item Env:FILELANE_HYBRID`。不需要更换、升级或修改第三方库。

## 真实机制与边界

只有低倍率大图、可验证的普通静态便签才可用轻量画层；选中/hover/拖动/编辑/键盘、真实文件与复杂原生交互保留真实节点，真正有连线、无法可靠推断的旋转嵌套、特殊组件和超出原生提升/内存预算的混排图完整回退。真实文件/图片/空文件夹可与静态普通便签处于同一个图，不是将文件渲染成不可交互的截图。真实副本/引用仍来自同一原图，原 MiniMap、Fit、选择和保存仍由原生引擎管理。

对首次触笔已针对此前确定的差异：在真实 pen pointerover 读取实际静态命中、原生恢复后按同一个真实 item 与 pointerId 再核验实际 DOM 目标；之后只使用可信的兼容 mousedown、mouseup、click 和原生 XYDrag；没有合成鼠标事件或假造拖动。无兼容鼠标的真实静止触笔点击才走原有选择与实际 DOM 焦点。实际物理触笔压力、系统级跨软件文件拖出不应凭模拟输入宣称已验收。

画层无法获得 2D context、绘制异常或 contextlost 时自动恢复所有原生节点，不在图模型中隐藏任何对象。到达预算的同层静态缓存有有界 scratch 回退。分段画层原始像素上限16,777,216（64MiB，浏览器/GPU实际占用另计），单卡图集不超过10×1024²页（40MiB原始像素）和一个重复利用的单卡 scratch。

## 开发构建和依赖

工作路径：`F:\AI\geren\FileLane`。
- Vite 插件 `scripts/hybrid-experiment-vite.ts` 只转换固定版本 @xyflow/react 13.1.0 中明确的唯一 NodeRenderer 编译锚点，直接调用现有渲染器。@xyflow/system 为现有安装版本 1.0.2，作为直接引用的已有依赖精确固定。未编辑 node_modules、未升级/拉取上游、不添加另一个画布引擎。
- 开发启动与构建共用插件；Vite optimizeDeps 排除 @xyflow/react 以避免开发服务提前打包绕开 seam。若版本/锚点不适配，明确警告后保留原生渲染，而非让整个桌面程序无法打开。
- 关键文件：`useHybridOverview.tsx`、`hybridPlan.ts`、`hybridPaperLayer.tsx`、`hybridCardAtlas.ts`、`hybridColdMouse.ts`、`settings.ts`、`vite.config.ts`。逐节点真实测量检查及混合成本守卫来源见历史 V4b 记录。

## 安全开发入口

正常 `start-dev.bat` 仍执行原有 `start-dev.ps1`→`bun run dev`，它原本会强制清理端口与同名进程。如已有工作，**不要为了验收去运行这个强制清理路径**。

新增安全隔离入口，保留相同 Tauri/Vite 开发链但使用独立临时 app identifier、appDirectoriesOverride、随机本机 TCP 端口、私有 WebView2 profile；不杀已有进程。用户实际交互试验只创建/打开可丢弃的合成项目。

```powershell
Set-Location -LiteralPath 'F:\AI\geren\FileLane'
.\scripts\start-dev-isolated.ps1
# 若要完全原生的隔离开发窗口：
.\scripts\start-dev-isolated.ps1 -NativeOnly
```

默认开发端口仍为5173；该隔离入口通过 FILELANE_DEV_PORT 与 Tauri devUrl 同时覆盖，避免以前单独传 -Port 只改变清理端口、没有改变实际服务器端口的问题。

## 验收与版本状态

初始默认生产独立包（无旧 EXPERIMENT/MIXED 环境变量）：`src-tauri/target/debug/filelane-p6-production.exe`，SHA256 `D37F626446835FC831E7199BD5742E8E933FA80277639FF3E7C96E5B3217B67D`；51项相关前端专项与TypeScript通过。构建级原生回退独立包 `filelane-p6-production-native.exe` SHA256 `4B5490E14B5A456C31B27B5059E807469EC8430F7B212254F37490059395C691`，实际前端无混合标识；随后默认前端再次构建确认有混合标识。待最终窄生命周期复编及实机端对端验收完成后，以下补充最终候选包结果。

开发路径真实测试曾暴露两个不应掩盖的失败：隔离脚本第一版的 PowerShell `$home` 大小写冲突（`$HOME` 为只读），已改用 `$privateHome`；Vite 将 ESM 型的 XYFlow 本体排除预打包后，其嵌套 CommonJS `react-compiler-runtime` 不能直接提供命名导出 c。已按 [Vite 官方 optimizeDeps 文档](https://github.com/vitejs/vite/blob/main/docs/config/dep-optimization-options.md) 将它单独加入 `include: ['@xyflow/react > react-compiler-runtime']`，不重新优化 XYFlow 本体，不加全量 force，也不修改安装目录。实际 dev 窗口重跑结果待下方最终记录。
### 初始默认包与真实开发服务

标准四规模适配/100%编辑先完整验收8组：100 59.94/59.94、1k 59.29/58.04、5k 59.94/59.94、10k 59.94/59.94 FPS。低倍率真实原生+静态为1+999、1+4294、1+4711；标准5k/10k部分入屏，不误称全图。真正完整入屏的紧凑纯10k为56.97 FPS、混合簇10k55.90；普通混合1k56.91、5k51.69。密集交错10k全部原生回退25.13、密集关系1k全部原生19.71。构建级原生独立包实际验证1k53.60 FPS且1000真实原生、0静态。15个正式测量（14个默认包及1个独立native-only回退包）全部核实真实位移、拖中磁盘不变和松手精确保存；[逐项原始值CSV](CANVAS_P6_HYBRID_PRODUCTION_INITIAL.csv)。

初包非悬停的可信CDP首pen/touch在0原生+1000静态时第一次即正确恢复1000真实壳、唯一选中并聚焦n527。首pen真实兼容鼠标拖动同Round13完全一致，均30个实际位置变化，(3850,2640)→(4358.4302,3032.8779)，真正落盘且拖中磁盘未变。冷鼠标点击/拖动/右键/双击编辑/Tab也通过；不是物理笔压力或系统级跨软件拖放的验证。

运行时设置首次默认开启；实际 UI 关闭后完整1000原生/0静态，重新打开应用仍关；实际开启恢复74+926，再重开仍开。人为诊断实际静态 canvas 的 getContext('2d') 返回 null 时，拒绝次数1，74+926恢复1000真实原生，图与合成文件不变；并非真实GPU设备故障。

最终源码的安全开发入口已实际启动独立 Tauri 窗口、随机 localhost:62148；真实 Vite HTTP 模块200响应有混合渲染 seam，react-compiler-runtime 解析为实际 .vite/deps 优化的ESM模块。开发态真实1k默认1原生+999静态、完整1000小地图，58.68 FPS、56次真实位置变化、按住磁盘不写、松手准确保存。所有本次独立进程及随机端口已正常退出。真实截图：[独立开发窗口](canvas-p6-evidence/production-dev-isolated-canvas.png)。没有运行原本强制结束同名进程的普通启动脚本。
最终收口补丁包括：每个匹配的真实 pen pointerup 均安排有界 token 清理（包括移动后没有兼容 click 的分支），避免旧 token 消费后续事件；在用户关闭混合功能、绘制退回或不属于项目主画布的 React Flow 上，不再持有完整 nodes/viewport/edges/connection 增量订阅，也不扫描大图资格。这里不声明虚拟读屏光标等所有无鼠标访问路径与原生完全等价，需原生访问时可随时关闭设置。
## 最终正式候选已冻结（production2）

不设置任何实验变量的默认 Windows Tauri 构建，`src-tauri/target/debug/filelane-p6-production2.exe`（独立验收标识、临时项目），SHA256：

```
85C3CE3C9B8B44FEEA44E4B6DB6DBE1B0342E2A1C7F9616C00037ACFB34BEF01
```

最终源码 51/51 相关前端测试（7文件）及 TypeScript 类型通过。此前基础P6的4个后端保存保护专项仍有原验收记录。本次不运行无关全量测试；无上游/node_modules修改或Git推送。正常开发入口与构建均默认启用，不再要求 EXPERIMENT/MIXED；默认打包前端中确有混合层标识，独立环境级 native-only 包无此标识。

| 精确最终包、同一合成样本 | 适配FPS | 真原生+静态数量 | 视口/结论 |
|---|---:|---|---|
| 纯1k | 59.94 | 1+999 | 全图，近60 |
| 纯5k标准 | 59.95 | 1+4294 | 4295可见，≥45 |
| 纯10k紧凑 | 55.79 | 1+9999 | 10000全入屏、≥30 |
| 普通5k混合 | **43.14 / 51.77 / 51.38** | 75+4220 | 同样真实4295可见；2/3达45，非稳定全达标 |
| 混合10k紧凑簇 | 55.41 | 74+9926 | 10000全入屏、≥30 |
| 复杂交错10k | 25.12 | 10000+0 | 10000全入屏、完整原生退回、未达30 |

8/8最终正式组均有真实位移、拖中磁盘静默和松手精确文件回读。保留混合5k首轮43.14 FPS的异常（两个后续独立样本51.77/51.38）；不能用历史包或最好值代替最终结果。完整 [终版 CSV](CANVAS_P6_HYBRID_PRODUCTION_FINAL.csv)。初始默认包普通密集关系1k全部原生回退19.71 FPS；交错10k最终25.12与原V4b25.40/正式基线25.08同图接近，不是复杂图普遍流畅。

**终版交互复验。** 真实未挂载节点第一次 mouse/touch/pen 均正确恢复并选中、聚焦；CDP兼容pen拖动30个实际变化、目标坐标完全与Round13一致、按住不写、松开准确保存。运行时设置默认开；关闭实际1000原生/0静态，重开持久保持关闭；重新启用恢复74+926，重开保持开启。原样三次重开→Fit→实际文件夹点击，相机稳定，原生文件右键、图片双击真实lightbox、文件拖动、上层便签命中及24个临时源文件内容/hash不变，独立原生测试全部退出。

终版真实操作截图：[加速重新启用](canvas-p6-evidence/production2-toggle-restored.png)、[原生文件右键](canvas-p6-evidence/production2-file-right.png)、[原生文件拖动](canvas-p6-evidence/production2-file-drag.png)、[原生图片预览](canvas-p6-evidence/production2-image-double.png)、[原生文件夹点击](canvas-p6-evidence/production2-folder-click.png)。独立开发窗截图见前一节。物理笔压感、所有平台辅助访问、真正跨程序拖出原文件和密集连线性能不是此验收覆盖范围。遇到不适用或特殊图会保守退回原生，用户也可随时切换设置。
