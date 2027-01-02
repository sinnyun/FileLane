# 实际 Windows 应用基础文件与媒体工作区验收

本项沿用 `scripts/test-business-real-app.py` / `test-architecture-real-app.py` 私有应用 runner，只在该 runner 已启动的同一 FileLane Tauri/WebView2、独立配置和非 input desktop 中通过 CDP 操作真实用户入口。不自行编译、启动第二个程序、打开外部应用或访问用户正常项目。

模块：`scripts/architecture-real-app-file-cases.py`，导出 `exercise(page, root, report, api)`。目录限定为 runner 已创建的 `filelane-architecture-acceptance-*` 临时目录及其子目录，进入前通过真实 `host:get-info` 验证当前配置和缓存的位置。所有测试源、目的、同名冲突和删除目标均为测试脚本自己生成的文件。两已迁移印刷尺寸和图像元数据报告包须实际启用；普通文件功能不因其身份变化而重新注册独立文件操作。

## 实际验收清单

- 双栏切换并浏览构造源/目的；Ctrl 多选/反选，另一栏保持未选；通过工具栏新建空文件与空文件夹。
- F2 中文及 Unicode 重命名，字节哈希保持；同一右键菜单复制/移动到对侧，源、目的哈希和存在状态符合语义。
- 同名冲突选择跳过，源和已有目标均保持原字节；对唯一可丢弃的合成样本 Shift+Delete，明确确认恰好 1 项，删除后检查守护源未受影响。不读写真实系统剪贴板或回收站。
- 真实红色 PNG 首次显示；外部同名同字节长度原地改写成蓝色、另新增绿色图片，均不点击刷新，在实际 WebView2 中读取可见缩略图像素及计时，且独立选择保持。
- 仅在 baseline 私有项目中加入新合成外联目录，保存实际文档；核对持久化节点、目录来源、通过该文件夹顶部按钮打开真实聚焦浏览窗口及绿色缩略图。检查外联源字节不变、未在源目录创建项目元数据。
- 所有固定守护文件 SHA256 和 active 功能扩展集合前后一致。

## 复跑及证据

从项目根目录（已有本地构建依赖及 Playwright）：

```powershell
python -B scripts/test-architecture-real-app.py prepare
python -B scripts/test-business-real-app.py build --root <PRIVATE_ROOT>
python -B scripts/test-business-real-app.py run --root <PRIVATE_ROOT>
```

只执行统一 runner，该模块不具备单独启动能力。每项结果写入 runner 主报告并另存 `real-file-interactions.json`，故障时保存截图（若 CDP 仍可读）；真实文件对照保留 SHA256、选择状态、源/目的存在、像素比例和耗时。实际结果等待统一私有应用验收；未执行的项目不能以计划断言代替结果。


## 真实测试中发现并修复的画布崩溃

第二次真实私有 Tauri/WebView2 运行时，基础文件操作和 watcher 缩略实际像素验证均已通过；打开合成项目后迅速返回浏览，整个 React 根界面被卸载（CDP 仍然连通）。真实控制台先报 SVG `circle/pattern` 非有限坐标，随后 React `Maximum update depth exceeded`（`forceStoreRerender/updateStoreInstance`）。检查写盘项目文档时 viewport 坐标及尺寸有效；不是旧项目数据异常，也不是浏览“单栏”选择器错误。

原因：项目打开后延迟 60ms 自动请求 fit-view，而工作区切换保留旧画布 DOM、以 hidden 隐藏。旧 fit-view 启动 250ms D3 相机过渡；当其实际插值读取到零宽高 extent，插值会产生 NaN（使用项目现装的 `getViewportForBounds` 与 D3 `interpolateZoom` 单独可复算）。XYFlow MiniMap 内部 snapshot 对矩形各数值使用 ===；NaN !== NaN，令 React 认为相同状态每次读取都改变，最终触发最大更新深度。

修复保持原项目、画布及定位操作：
- 隐藏/零尺寸视口不启动 programmatic fit 或相机转换；自动打开项目的 deferred fit 改为立即执行，保留用户可见画布的动画。
- 在工作区隐藏或真实尺寸归零时中止排队 fit、相机过渡及节流状态提交；保存最近有限可见相机，不重新居中/修改项目节点。
- 非有限相机不进入核心 CanvasState；viewport 计算值有限化；MiniMap/Background 不消费非法 viewport 快照。

`scripts/test-canvas-hidden-camera-browser.py` 在真实 headless Chromium 中模拟文件桥接、实际点击项目和浏览工作区：画布挂载后 0/5/20/45/65/100/150/220ms 八种时点隐藏，经过旧动画时长后返回，**8/8 通过**；无 pageerror、无非有限 SVG viewport 警告，节点均可见、相机仍有限。定向画布 logic/integration/selection 42/42 通过，另补新增 converter 用例后 logic 21/21。这是浏览器交互回归，不代替第三次真实 Windows 应用复跑。证据 [hidden-camera-browser.json](actual-app-file-interaction-evidence/hidden-camera-browser.json) 与 [截图](actual-app-file-interaction-evidence/hidden-camera-recovered.png)。

删除测试另确认此前的 Python `page.once('dialog')` 自动解绑后又在 finally 中手动移除，产生 KeyError 并掩盖界面已删除的结果。改用 `page.on('dialog')` 与显式移除，仍须通过实际目标消失及守护文件哈希验收，不以 toast 代替磁盘证明。


## 第三次原生运行实际结果

原生 Windows FileLane/WebView2（独立配置、同一受管非 input desktop）在修复后对真实工作区快速切换进行 **6/6 轮**检查：所有实际 camera transform 均有限，React/NaN 错误 **0**；[数据](actual-app-file-interaction-evidence/native-canvas-hidden-regression.json) / [实际界面](actual-app-file-interaction-evidence/native-canvas-hidden-regression.png)。

基础文件专项此轮 **12项通过 / 1项失败**，九个已安装独立扩展全部 active，测试前后集合一致、4 个固定守护源哈希一致。实测 Unicode F2 510.61ms（前后哈希相同）、复制 677.24ms（源保留、目标 SHA 相同）、移动 943.89ms（源消失目标 SHA 相同）、同名冲突跳过 673.70ms（双方各自原 SHA 保持）、明确只删除一个生成的合成文件 182.34ms（原件删除，守护文件完好）。实际看见红色初始 PNG 124.27ms、同尺寸同字节长度替换蓝色 1139.28ms、绿色新文件 997.63ms，三次缩略图像素验证均 0.875，无手动刷新，独立兄弟选区保持。

第三轮外联验收停在正常项目主页：测试用瞬时 `is_visible()` 判定在页面异步挂载中跳过应点击的项目卡。截图中 baseline 合成项目卡已正常出现，界面并未崩溃；此轮 **仍不计外联/焦点通过**。测试改为等待该卡真实可见后点击、验证实际项目路径，待专项真实复测。这里不直接调用状态 API 或补写项目 JSON 来伪造业务通过。

实际证据：[逐项哈希/结果](actual-app-file-interaction-evidence/native-files-third-attempt.json)、[复制](actual-app-file-interaction-evidence/files-copy.png)、[移动](actual-app-file-interaction-evidence/files-move.png)、[初始缩略图](actual-app-file-interaction-evidence/files-thumbnail-original.png)/[替换](actual-app-file-interaction-evidence/files-thumbnail-overwrite.png)/[新增](actual-app-file-interaction-evidence/files-thumbnail-external-create.png)、[原外联用例失败界面](actual-app-file-interaction-evidence/files-fail-canvas-reference-and-focus.png)。

以上耗时均单次合成样本真实交互，仅作为本机功能验证及 watcher 时间证据，不声称整体速度提升，也不证明大图库、Explorer OLE、系统剪贴板或回收站路径（本轮未操作这些系统全局资源）。


## 外联引用与顶部聚焦入口最终原生复测

第五轮已在可见的『项目操作』菜单中真正点击『添加到画布作为参考』，出现目标项目添加成功提示；项目 JSON 中存在真实外联目录节点，`kind=folder`，`metadata.isRef=true`，画布显示源目录文件和绿色缩略图。这一轮顶部聚焦按钮却被左侧目录树截断；Playwright 报告元素已存在且启用，但 `.fl-left-rail` 内的 `.fl-tree-status` 实际截获 pointer。此为生产可达性问题，并非再次黑屏，亦不能由标题栏的另一个聚焦按钮冒充通过。

修复在共享 BaseCanvasNode 顶部 NodeToolbar 上保留 XYFlow Portal、原锚点、原选择机制及内容，仅以独立 CSS translate 将超出部分夹紧到实际 `.react-flow` 矩形（8px余量）。左右及上下边都有限制；只有选中且真实挂载的工具栏观察其 transform/尺寸和画布尺寸，合并在逐帧检查，不遍历节点；窄空间原按钮换行，超高时允许滚动。正常工具栏内部原弹层不强制裁剪。

最后一轮原生真实重开此前已经写盘的同一外联节点，不再新增参考目录。实际顶部工具栏完整矩形 `[249,143.27,818,174.61]` 落在实际 canvas `[241,132,995,814]` 中；聚焦按钮 9 个采样点均由该实际按钮接收 pointer，真实 click 打开共享聚焦浏览，显示绿色源图实际像素比例 0.812；关闭聚焦后两源 SHA256 完全相同、源仍没有项目元数据目录。**最终外联持久化 + 顶部聚焦 1/1通过，1.944秒；此前基础12项及此项至此均有真实通过证据。**

证据：[第五轮添加成功提示](actual-app-file-interaction-evidence/files-reference-browser-result.png) / [已落盘节点实际画布](actual-app-file-interaction-evidence/files-canvas-reference.png) / [第五轮检测到遮挡](actual-app-file-interaction-evidence/files-focus-toolbar-obstructed.png) / [最后一轮完整可点工具栏](actual-app-file-interaction-evidence/files-focus-toolbar-clamped.png) / [实际聚焦浏览](actual-app-file-interaction-evidence/files-focus-browser.png) / [真实绿色像素](actual-app-file-interaction-evidence/files-focus-thumbnail.png) / [最终原生哈希与命中矩形](actual-app-file-interaction-evidence/native-file-focus-final.json)。

工具栏修复定向 geometry 4项+已有 ReactFlow integration 共22/22、原聚焦工作区 headless 回归10/10。真实外联参考及聚焦没有改写源图、没有使用系统剪贴板、没有打开用户真实项目。耗时为单次重复功能证明。


补充的 `python -B scripts/test-node-toolbar-clamp-browser.py` 真实 headless Chromium **3/3**：画布左缘工具栏实际补偿 +124px、右缘 −109.8px，二者真实 pointer click 均打开对应聚焦；选中同样仍可见的节点后从 1440×900 缩小至 960×640，工具栏仍在实际画布内且按钮中心真实命中。顶部及底部边界由定向几何单元覆盖，不冒称独立真实顶部裁切样本。见 [3项几何数据](actual-app-file-interaction-evidence/toolbar-clamp-results.json) 与 [左](actual-app-file-interaction-evidence/toolbar-left.png) / [右](actual-app-file-interaction-evidence/toolbar-right.png) / [窄窗](actual-app-file-interaction-evidence/toolbar-narrow.png) 实际截图。此 headless 套件为模拟只读 IPC；上面的真实 Windows 顶部入口才是实际原生业务验证。
