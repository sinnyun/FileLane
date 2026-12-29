# P6：减少可见节点壳的下一阶段实验（不在默认程序中）

> **历史资料（对应原方案/当时阶段，不是现行功能清单）。** 已按 0.1.3 归类至 [历史索引](history/README.md)，原始过程和验收结论保留。旧轨道/泳道已归档；当前实际功能、界面与代码以 [现行文档中心](README.md)、[功能手册](CURRENT_FEATURES.md) 和 [架构索引](ARCHITECTURE_CURRENT.md) 为准。

**现状。** 默认实现仍保留每一条原生 NodeWrapper、一个主画布、一个数据模型和原小地图。这里的实验不会修改画布、落盘项目或依赖包。它只检验在减少原生节点壳之前必须正确的几何/层级规则；不能用它报告成品帧率。

## 为什么不能简单过滤 nodes

核对本项目实际安装的 `@xyflow/react@13.1` 源映射：NodeRenderer 调用 `useVisibleNodeIds(onlyRenderVisibleElements)` 然后为每个 ID 创建原生 NodeWrapper；公开的 nodeTypes 只替换子内容，不能分离“存在于图”与“挂载外壳”。MiniMapNodes 从全量 nodes 生成 ID，遇到 hidden 节点会不画。NodeWrapper 自己负责焦点、Tab、键盘移动、读屏通告、端口测量、鼠标和原生拖动。把未选节点从 nodes 删除、标记 hidden、给它 display:none 或直接移走 React 托管的 DOM 都不是一个可交付的修复。

## 可执行的第一步：同一数据的空间命中和分层

从项目目录运行 `bun scripts/canvas-p6-spatial-probe.mjs`（使用项目原有的 RBush）。它构造 10,000 张合成卡，不读写项目。空间索引只存 resolved world bounds、真实 id、原生 z 与同层顺序，不复制内容和业务数据。做点命中/框选候选查询、移动恢复、同层覆盖顺序、与原生文件卡相交的静态卡提升；哪怕只让一张卡成为活动原生卡，索引仍保留 10,000 个 id。重叠之处为正确起见宁愿多保留原生卡。几何验证既不是 XYFlow 挂载验证，也不是性能成绩。

## 下一步如何在真实画布验证

1. 单独的开发实验入口，不启用默认路径。首先限定无边、非旋转、未锁、非分组、非 schema 的普通小尺寸便签。关系、图片/文件、含原生控件、编辑/锁、聚焦和所有其他节点保持原生。如果数据/输入不满足守卫，退出实验，不更改图、选中或相机。
2. 在**同一个**受控图和原 viewport 中，给渲染层一个明确的“此 ID 由低倍画层呈现”的扩展点。要么采用上游正式入口，要么项目单独维护有版本约束和测试的渲染适配。禁止修改 node_modules 作为交付。不能同时维护第二个节点列表作为事实来源；Fit、MiniMap、撤销和存储都读原始完整图。
3. 以实际 internals.z 和 DOM 同层顺序绘制可见静态项，画层不接管元素事件；hover/键盘导航/菜单/编辑/连接/正在拖动者优先保留原组件。静态面仅在视口、主题、实际数据变化时重绘；拖动一张卡不要重绘全图。屏幕坐标经过原 viewport 转换，精确命中仍返回原 id，无独立流程图。
4. 原生首击是硬门槛：鼠标未先移动、刚切换视口、触摸/手写笔无 hover 时，浏览器选好的首事件 target 不会因挂载一个按钮自动改写。不能把伪造的 PointerEvent 当作受信任系统拖放。若当前输入未能保证原生 ID，首版直接恢复原生模式；从键盘进入画布前恢复可访问遍历次序和真实焦点。测试框选跨原生/静态、同层重叠、窗外拖放、右键、双击、连接后撤销、取消和高倍恢复。
5. 发布门槛：在同一窗口/视口/图、相同缩放下至少三次真实拖动；记录平均 FPS、首位移时间、真实变位间隔 P95、最长帧、保留 DOM 数、完整图/小地图数。还有文件不变/松手持久化/重开/撤销。在有边、文件混合、1k/5k/10k、全图实际可见和默认最小缩放两种边界分别报告。任何风险分支未通过，就保持当前保守默认。

## 真实独立实验构建（不进入默认版本）

从 FileLane 根目录执行：

```powershell
$env:FILELANE_HYBRID_EXPERIMENT='1'
.\scripts\build-canvas-p6.ps1 -Variant hybrid2b
Remove-Item Env:FILELANE_HYBRID_EXPERIMENT
```

生成的独立应用位于 `src-tauri/target/debug/filelane-p6-hybrid2b.exe`。使用临时 Tauri 应用目录、独立 app 标识与原生主画布；原 `start-dev.bat`、默认构建及正式 Round13 不启用它。实验 Vite 插件仅在环境变量精确为 1 时，对实际安装的 @xyflow/react 13.1.0 编译文件检查唯一锚点，改变 NodeRenderer 挂载 ID 和静态层插入；没改 node_modules、没改图的 hidden/node 列表、小地图、框选数据源或存储。若依赖版本或源码变动，该实验构建显式失败。

独立模块：`hybridPlan.ts`（可见几何空间索引与真实层叠顺序）、`hybridPaperLayer.tsx`（只画世界坐标转换后的视口范围）、`useHybridOverview.tsx`（原生输入/模式守卫）、`hybridColdMouse.ts`（仅实验真实鼠标冷命中的原 XYDrag 桥）、`scripts/hybrid-experiment-vite.ts`（构建隔离）、`hybrid-overview.test.ts`（直接几何和顺序断言）。现用原生 NoteOverviewStore 的同一启用状态，只有全部普通无关联文件便签、无边、至少900个图项、≤12% 时可进入；混合图片/文件/嵌套、锁、schema/聚焦、触控/笔/键盘等保守回完整原生。实验的首触/冷交互体验仍是验收门槛，不是默认功能。

### hybrid1：首版真实证据

| 场景 | 原正式 Round13 | hybrid1 | 实际内容 |
|---|---:|---:|---|
| 1k 标准适配 | 约55.8 FPS | 56.85 FPS | 15 原生 +985 静态，移动平均27.3ms |
| 5k 标准适配 | 约44.7 FPS | 46.46 FPS | 35 原生 +4260 静态，移动平均27.81ms |
| 10k 标准适配 | 45.30 FPS | 44.14 FPS | 38 原生 +4674 静态，移动平均29.28ms |
| 10k 紧密全入屏 | 27.03 FPS | 34.87 FPS | 3775 原生 +6225 静态，移动平均31.08ms |

全入屏夹具的 10,000 项确实同时处于视口，比较时使用同一原始夹具、缩放和视口。全部保留真实小地图数据、真实移动和磁盘保存。5k 与10k标准适配仍可能不是全入屏。10k全入屏正式基线实际移动平均134.45ms、P95 166.8ms；hybrid1 平均31.08ms、P95 50.1ms，首位移却仍有约1.126秒延迟。诊断 trace 显示首次600ms JS self467ms、Layerize6.6ms，持续层化均2.39ms/次（Round13约13ms/次），说明降原生壳确实缓解分层，但首选重建、绘制成为新瓶颈。鼠标冷首击失败复现：空白激活 1000 静态后没有预悬停的真实首击只让全部原生恢复，没有选中；不能算通过。1k 100%高倍、混合24个真实文件/图像/文件夹、1k+1936条边的守卫均实测保持完整原生，持久化正确，后者仍约20.77 FPS，未获加速。

### hybrid2b：从一张静态面改为交错层级

首版的原生框与静态框之间通过传递相交提升保守排序，紧密排列会提升多达3775个本不重叠的本体。参考 BlockSuite 的 Z 分段思路，第二版按 XYFlow 原实际顺序和 z 插入同父容器内的少量画层，与原生节点同级、命中层不抢鼠标；超过8个静态批次直接退原生。空间索引仅更新实际变化项。无重叠静态批次用一层透明度保留原关联暗化，有重叠则按静态卡独立绘制。鼠标没有预悬停时使用真实的浏览器 mouse event 与现有 XYDrag store 路径，不伪造任何鼠标事件；当前待实机确认。
### hybrid3：冻结的纯便签实验

完整同一夹具（10,000 个全部入屏，1 原生 + 9,999 静态，2 个真实 canvas，10,000 原生小地图）连续三次 **56.41 / 56.94 / 56.48 FPS**；真实移动平均 27.81 / 27.81 / 28.13 ms，P95 约 50 ms，首次位移 226–280 ms、最长绘制帧 83.4 ms。相比 hybrid2b 的约 1.234 秒首位移、900.9 ms 最长帧，确实减少了大幅卡顿，但仍不是无延迟。均实际位移、拖中磁盘静默、松手精确落盘。

CPU profile 定因 hybrid2b 首 1000ms 内 `HybridPaperLayer` 绘制共约 633.9 ms（fillText 280.1、fill 233.1、roundRect 62.9）；索引更新仅约 6.7 ms，原生壳/静态数量在拖动中始终没变化。因此 hybrid3 只给真正有覆盖的静态批次使用单卡低倍图集，未给稀疏布局引入必要性不明的缓存。每张卡的纸面、真实标题、真实摘要先合成为一个小尺寸 sprite，再以正确的单卡透明度绘制；不复制图或命中模型。按有效屏幕缩放/主题分桶，内容/尺寸变更重新 raster，同尺寸复用；2 raster-pixel 间隔抗采样串色；最多 10×1024²页（约 40MiB RGBA 原始像素，GPU/浏览器实际占用另计）和 1 张循环单卡 scratch，超限不删卡。所有屏幕运行层共最大 16,777,216 backing 像素（约64MiB原始RGBA，超出1×预算回原生），也不分配整个世界大小图画。

标准四规模真实初轮均持久化：100 适配/编辑 59.30/59.94；1k 59.93/57.42；5k 59.94/59.94；10k 59.32/59.94。标准 10k 适配可能仅部分可见；第三段全入屏测试单独报告，不能相互混算。

冷普通鼠标单击目标原先无 DOM 时（1k、0 原生 +1000静态），真实 first down/mousedown 来自 Pane，经原 XYDrag/选择 API，第一次即选中实际 ID，恢复真实节点并取得键盘焦点；hybrid3 复验目标 n527 真实 focus wrapper（hybrid2b 曾停留 body）。hybrid2b 冷拖 57 个真实变位并精确保存，冷右键是该节点菜单；冷双击实际 trusted dblclick，以真正 textarea 打开。100% 恢复原生 rich 节点；拖动中 Escape 恢复旧位置、磁盘不变；模拟首 touch 恢复及选择正确；模拟首 pen 恢复原生但未选择，不能宣称完整笔交互，真实硬件未验证。

独立 v3 试用构建：不设置 mixed 参数，只显式设置 EXPERIMENT=1（此命令不清理其他进程）：

```powershell
$env:FILELANE_HYBRID_EXPERIMENT='1'
Remove-Item Env:FILELANE_HYBRID_MIXED -ErrorAction SilentlyContinue
.\scripts\build-canvas-p6.ps1 -Variant hybrid3
Remove-Item Env:FILELANE_HYBRID_EXPERIMENT
```

已验证默认前端 bundle 重新构建后不存在 `data-filelane-hybrid` 标识；生产路径不启用任何实验过滤。24项聚焦专项和 TypeScript 通过（另有此前 Round13 的55项前端与4项后端验收）。以上数据来自合成项目，不读取或更改用户项目。
hybrid3 实验冻结二进制 SHA256 `12541C8EB7B06BDE908D3A0413F08DB1B0929D9BF000031EE31DFA4E803230C0`。逐次实验指标见 [HYBRID3 CSV](CANVAS_P6_HYBRID3.csv)。[同一全10k暗主题实机图](canvas-p6-evidence/hybrid3-compact-dark.png) 与 [浅主题实机图](canvas-p6-evidence/hybrid3-compact-light.png) 是真实隔离 Tauri 视窗。实际缓存观察在10000张静卡下为2张脱离DOM的1024²图集（8MiB原始RGBA）；真实保存多行内容后同节点的低倍区域像素发生变化，主题切换也发生变化，放大可见完整新文本，再适配回1万静卡得到一致的新像素。主题转换短暂同时存在新旧图集共4页（16MiB）后回2页。真实 CPU profile 首1000ms 的相同 painter 总样本从 hybrid2b 的633.9ms 降至hybrid3的42.5ms，drawImage31.1ms，原来的逐字/逐形状热点消失。混合原型不假设 atlas 能减少所有类型工作板的成本。

### hybrid4：另一个显式开关，仅无边的普通文件管理混合图

目标是让若干普通便签与真实文件、图片和普通空文件夹共用这一张主画布，保留文件原生卡本身，不把真实文件卡转成图像代理。必须显式同时设置两个构建变量：

```powershell
$env:FILELANE_HYBRID_EXPERIMENT='1'
$env:FILELANE_HYBRID_MIXED='1'
.\scripts\build-canvas-p6.ps1 -Variant hybrid4
Remove-Item Env:FILELANE_HYBRID_EXPERIMENT,Env:FILELANE_HYBRID_MIXED
```

生成 `src-tauri/target/debug/filelane-p6-hybrid4.exe`，冻结包 SHA256 `8A455D1BCE648F08044F447DF7250DC3E1DF38D93E3B6B5FBAFC10DFF685054F`。该脚本自身不清理 5173 端口和已有 FileLane 进程。**试用时直接启动这个独立 exe，使用新临时项目**；不要用通常会关掉同名进程的 `start-dev.bat` 代替，也不要同时把真实工作目录放进两个实例并编辑。

实现细节：静态资格按节点与原本分派（音频/色板/版本栈识别）核对。无边、低倍、≥900总对象且≥500真实普通便签；单纯文件/图片/空文件夹/锁定卡保持原生，若静态纸处在较低原生卡上并可能接收错误的点击则也真实挂载；仅可证明同 z 与中间原生绘制边界互不相交的静态区域允许合并，活动节点、复杂边界保持原序。真实原生文件 hover/选中/拖动时主动恢复整张图的原生交互，外部拖入暂停静态表示；冷命中只委托明确仍静态的普通便签，不把 native 文件 AABB 假装成便签拖动。从属/旋转/隐藏/schema/组/归档/扩展文件夹/特殊音频色板版本栈及真实连线仍完整原生。V4 尚未得到实际输入验收前，不把这些守卫当成性能收益。原始默认构建已实际恢复且 bundle 不含实验标识。

复现脚本见 `scripts/canvas-p6-hybrid-acceptance.py`。运行 `python scripts/canvas-p6-hybrid-acceptance.py --help` 可查看实际模式及独立 fixture，区分历史 compact88 全1万（标准）与新增混合 fixture；测试不使用真实用户目录，不改变旧样本来提高数字。
注意：已经保留上面的 V3/V4 独立实测 exe 和对应 SHA256；当前共享源码后续加入了更保守的特殊卡分派、外部文件拖放暂停等实验守卫。仅设置 EXPERIMENT=1 仍选择纯图路径、不包含 mixed 模式；重新构建名称相同的包不保证字节与旧冻结包完全一致。请勿覆盖当前用于历史对照的二进制；要从最新源码重跑某一路径，可使用新 Variant 名称。
#### hybrid4 初轮的实机成绩及两个真实阻断

普通 mixed-empty（同一工作图中24张原生真实临时文件、图片、空文件夹）1k 适配两次56.91/57.52 FPS，75 原生+925 静态，原生小地图1000；同夹具 Round13 53.66/53.73。5k适配两次51.70/51.14 FPS，75 原生+4220静态、原生小地图5000；同夹具Round13 46.27/46.25。10k mixed-cluster 全量实际入屏 55.37 FPS，74 原生+9926静态、10000小地图，正确持久化。真实文件/图片/文件夹操作测试：正常原生 hover 恢复所有1000原生、真实文件选中与右键、图双击实际 lightbox、文件夹菜单、真实文件卡拖移并落盘；24个实际临时文件源路径/内容均未改变。真实高z上层便签与下层图片同位，首次命中且唯一选中顶部便签，和Round13相同。

注意普通物理非空文件夹与“画布包含子节点的展开文件夹”区分：历史 mixed 的磁盘文件夹中有 child.txt，但是画布图未声明 childCount/childPreviews，因此保留原生文件夹仍可与静态便签共存；未声称磁盘真实子文件整个交互已单独验收。声明式 group/rotation/nesting 等 guard 全原生；有1936边的1k密集图原生1000、0静态，21.37 FPS，未获性能收益。

**阻断1（相机）。** 原样重复打开合成1k并 Fit，Round13 三轮相同 y=500.050964；hybrid4 节点的 y=500.050964→513.89746→520.8208。画布矩形、项目节点世界位置、x、zoom不变，但计算的 viewport transform y=74.7629→88.6094→95.5327，且每轮写入新视口。鼠标 hover、click 前后的屏幕矩形各自没变；确实是实验引入的 Fit 缺口，非正常的点击抖动。上游 `@xyflow/system getFitViewNodes` 普通 Fit 只接受真实 measured.width/height 的非 hidden 项，`getNodesInside` 特意在缺少 handleBounds 时强制初次原生挂载并测量。实验原用声明式尺寸即可裁壳，错误抢先删除了需要实际测量的原生壳，可能使 Fit 只看部分节点。修正为逐卡必须有上游真实 measured.width/height 和真实 handleBounds 注册才可降级，没测的由原生 NodeWrapper / ResizeObserver 完成；不伪造 measured，不修改 Fit 算法，也不把 hidden 纳入 Fit。

**阻断2（复杂混排性能反而下降）。** 10k mixed-interleaved 原生节点分散位置，原始全10000确实入屏，但几何遮挡保护传播到3614原生+6386静态，只有12.33 FPS。即使位移与落盘正确也不可采用这样的性能回归。hybrid4b 增加成本守卫，提升的原生壳达到1000或超过视口25% 时完整回原生；没有弱化交互或删除文件。纯普通便签图即使开 mixed 模式也沿用 hybrid3 轻量规划，避免不必要的混合包络计算。

hybrid4b 的独立编译与28项相关专项已通过，正式本机包 SHA256 `B41A72D939EAEEECBF3C51CEE22049BE9A0AB6DF31E6C7D531F3F4C6F8C8AD47`。复现命令同前，Variant 改 `hybrid4b`，两实验开关均显式开启。待原生相机及两种回退实测完成，不能先称已修复。系统默认前端重新构建仍无实验标识。
**V4b 相机真实回归通过。** 同一 1k 私有项目、实际 open/reload→原 Fit→真实文件夹中心点击重复三次，原生 viewport x=29.3459 / y=74.7629 / zoom=0.0865409 及画布矩形三次完全恒定，与 Round13 相同，磁盘中保存的 viewport 也一致。实际混合层74原生+926静态，hover恢复1000原生前后节点位移为0px、真实目标正确选中。V4b 没有改 Fit 算法或在图模型中假造测量。
## 当前建议的安全试用入口

已经构建的最新版实验程序，无需重编译：

```powershell
Set-Location -LiteralPath 'F:\AI\geren\FileLane'
& '.\src-tauri\target\debug\filelane-p6-hybrid4b.exe'
```

这会直接启动独立标识的实验程序；不会执行 `start-dev.bat` 的同名进程/5173端口清理。请创建或打开**合成、可以丢弃的测试项目**，不要用真实项目同时在两个应用中保存。正常 FileLane 仍使用原一键启动脚本及默认非实验构建。

要从最新源码重建（保留现有冻结包用于核对历史）：

```powershell
Set-Location -LiteralPath 'F:\AI\geren\FileLane'
$env:FILELANE_HYBRID_EXPERIMENT='1'
$env:FILELANE_HYBRID_MIXED='1'
.\scripts\build-canvas-p6.ps1 -Variant hybrid4-recheck
Remove-Item Env:FILELANE_HYBRID_EXPERIMENT,Env:FILELANE_HYBRID_MIXED
```

如果只实验纯便签，不设 MIXED。若要用实际程序自动创建隔离样本并复验：

```powershell
python scripts/canvas-p6-hybrid-acceptance.py --variant hybrid4b --scenario compact --sizes 10000 --modes fit --repeat 3 --output "$env:TEMP\filelane-hybrid-compact.jsonl"
python scripts/canvas-p6-hybrid-acceptance.py --variant hybrid4b --scenario mixed-empty --sizes 1000,5000 --modes fit --repeat 2 --output "$env:TEMP\filelane-hybrid-mixed.jsonl"
```

存在真实鼠标、键盘及数据安全验收，仍不建议把混合实验作为默认路径：首手写笔 CDP模拟与正式版本有差异；混合有密集关系、复杂嵌套/旋转/特殊卡和交错提升过多时全部退原生，性能不保证；真实跨程序文件拖出未完整进行系统级操作验收，低倍边界快速反复切换也不是已验证范围。不修改上游、不修改 node_modules、不用真实项目测压力。
#### V4b 冻结性能验收

| 合成样本（均为真实 Tauri 主程序） | 总模型数 | 适配 FPS | 原生+静态卡数量 | 判定 |
|---|---:|---:|---|---|
| 普通混合（24真实文件/图像/空文件夹） | 1k | 57.50 / 56.88 | 75+925 | 接近60，未称持续60 |
| 普通混合 | 5k | 51.77 / 51.69 | 75+4220 | ≥45，两次通过 |
| 紧凑纯便签全部入屏 | 10k | 56.94 | 1+9999 | ≥30 |
| 紧凑混合簇全部入屏 | 10k | 55.83 | 74+9926 | ≥30 |
| 稀疏纯便签标准适配 | 5k | 59.30 | 1+4294 | ≥45 |
| 密集交错原生节点全部入屏 | 10k | 25.40 | 10000+0 | 正常退回原生、不达30 |

最后一项同夹具正式 Round13 为25.08 FPS（V4不正确启用混合绘制后只有12.33）。V4b真实保持所有10000原生节点和全部小地图，回归已消除，但不能把恢复原生算成性能达标。上述各组全部真位移、拖动磁盘静默、松手确切回读保存正确。标准5k 适配约4295可见，紧凑10k皆10000全入屏，按这两套场景分开统计。

逐次真实记录见 [HYBRID4B CSV](CANVAS_P6_HYBRID4B.csv)；28项专项及类型检查通过，不动无关全量测试，未提交或推送Git。
**V4b 原生操作最终回归。** 真鼠标文件右键菜单、图像双击 lightbox（实际加载1×1像素测试图）、文件夹 n502 真实中心选中、文件卡实际拖移43.27×29px后精确保存均通过，按住时磁盘未写。独立的24个源路径及合成文件内容/hash均未变化。重叠真实测试中，高z便签 n498 在低z真实图片上，实际选中正确唯一的n498且仍有混合层，不发生误派到文件。实际截图：[文件右键](canvas-p6-evidence/hybrid4b-file-right.png)、[文件卡拖动](canvas-p6-evidence/hybrid4b-file-drag.png)、[图片原生预览](canvas-p6-evidence/hybrid4b-image-double.png)、[文件夹原生选择](canvas-p6-evidence/hybrid4b-folder-click.png)。全程只访问私有合成项目，未验证真实跨软件拖出原文件，不能据此宣称全交互可替代正式程序。

若希望最大限度地隔离 Chromium 用户资料，推荐以下试用启动命令，而不是直接复用系统 WebView2 profile：

```powershell
Set-Location -LiteralPath 'F:\AI\geren\FileLane'
$oldProfile = $env:WEBVIEW2_USER_DATA_FOLDER
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path ([IO.Path]::GetTempPath()) ('FileLane-hybrid-trial-' + [guid]::NewGuid())
try {
  Start-Process -FilePath (Join-Path (Get-Location) 'src-tauri\target\debug\filelane-p6-hybrid4b.exe')
} finally {
  if ($null -eq $oldProfile) { Remove-Item Env:WEBVIEW2_USER_DATA_FOLDER -ErrorAction SilentlyContinue }
  else { $env:WEBVIEW2_USER_DATA_FOLDER = $oldProfile }
}
```

独立构建本身也指定了不同 Tauri app identifier（`dev.filelane.p6.hybrid4b`）和临时 appDirectoriesOverride；上述额外环境变量与验收脚本的私有 profile 机制一致。只创建/打开可丢弃的合成项目。默认启动路径和正式数据不会由这一实验强制退出或迁移。实验不自动清理既有真实进程；隔离试用结束请正常关闭实验窗口。
