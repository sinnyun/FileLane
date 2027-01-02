# 专业格式扩展：四工作区真实 UI 验收

日期：2027-01-02。本测试使用最终的独立 ZIP Worker 实测响应，FileLane 主程序的真实 React 界面、Cordis、菜单、检查器、报告浮层及 TaskService；Chromium 为隔离 headless，IPC 被测试桥替代。**Worker 报告来自真实独立包，浏览器不执行 Worker、Windows 系统调用或正式用户文件。** 真实 Windows 宿主跨进程证据另由原生集成测试记录。

## 报告来源

[worker-reports.json](worker-reports.json) 是 `FileLane-Extensions/docs/professional-format-worker-evidence.json` 的不改动副本（最后冻结的两个 ZIP 及样本 SHA、真实 V2 envelope、耗时均保留）。

SHA256: `e53ea0db29c14e2dfe7b47a6269323202d55928d0d555f3c89c92b17123bfa91`

| 独立包 / 入口 | 捕获的普通文件结果 |
| --- | --- |
| M1-B: `io.filelane.extensions.print-dimensions`，`print-dimensions` / `print-dimensions-batch` | sample.png 600 × 300 px，150.0124 × 150.0124 ppi，101.6 × 50.8 mm，密度来源 PNG pHYs |
| M2: `io.filelane.extensions.image-metadata`，`image-metadata` / `image-metadata-batch` | sample.jpg 120 × 60 px，Exif 方向 6，300 × 150 ppi，JPEG EXIF，1 页；明确不旋转源像素 |

脚本对每个报告的有序字段、单位、值、摘要和所属能力身份逐一比对，非仅检测文案或按钮。两个批处理还按实际选择顺序回放各自实际双文件报告。坏样本回放捕获的 Worker 错误文字到既有检查器和工具报告，没有虚假成功字段。

## 通过的检查点

[results.json](results.json) 来自最终一轮独立 headless 浏览器，**14/14**。

| 检查 | 验收结果 |
| --- | --- |
| 浏览 | 选择 PNG / JPEG，原右侧检查器读取两个包；顶部文件工具、原右键打开同一报告浮层，各准确一次调用 |
| 项目画布 | 选择真实文件节点，两包共用已有检查字段、文件工具和节点右键 |
| 资产库 | 在线素材右侧详情、标准文件右键均使用同一扩展能力 |
| 项目库 | 在线文件的现有“更多操作”与检查器均读取报告；离线归档文件不显示扩展动作或解析 |
| 浏览批量 | 每包两个合成文件的选择完整、顺序与实际 Worker 结果一致；不改源文件 |
| 损坏样本 | 两包均显示真实错误，检查器与工具均不显示伪造结果 |
| 选区 | PNG+JPEG 混选时两种格式限定工具均隐藏；资产库在线+离线混选无独立包动作 |
| 生命周期 | 通过设置 → 插件管理 → 已安装扩展关闭各包，一包停用不影响另一包；双包关闭后四空间无工具/检查器或调用残留；再开恢复既有入口 |
| 任务与安全 | 全应用共享任务面板 11 条成功、2 条失败，一次显式工具请求只记一条，不自动后台运行；未发送磁盘移动、删除、改名、复制或归档提取命令 |

没有替换 FileLane 的原订单尺寸检查、系统 QuickLook、原缩略路径或图像解析器；这两包是独立的明确只读入口。此脚本不评价新包的真实 Windows 执行、完整生产图像解码、OCR、CDR、Windows Explorer/OLE 或安装包能力，它们在其他阶段单独验收。

## 主要实际截图

- 浏览： [PNG 检查器](browser-0-inspector.png)、[PNG 报告](browser-0-report.png)、[JPEG 报告](browser-1-report.png)
- 画布： [JPEG 检查器](canvas-1-inspector.png)、[印刷报告](canvas-0-report.png)
- 资产库： [JPEG 报告](asset-1-report.png)、[PNG 检查器](asset-0-inspector.png)
- 项目库：[PNG 检查器](library-0-inspector.png)、[JPEG 报告](library-1-report.png)
- 批量与错误：[PNG 双文件报告](browser-0-batch.png)、[JPEG 双文件报告](browser-1-batch.png)、[PNG 损坏](browser-0-corrupt.png)、[JPEG 损坏](browser-1-corrupt.png)
- 生命周期：[停用后仍保留普通文件交互](disabled-browser-menu.png)、[启用后报告恢复](canvas-restored-report.png)、[共用任务历史](task-history.png)

截图是隔离的真实程序网页，不使用真正的用户目录；合成文件无实际缩略图或 AI 索引数据。

## 复跑

在 FileLane 项目根目录执行：

```powershell
python -B scripts/test-business-extension-ui-browser.py
# 可选：使用另一份真实 Worker 捕获的同样协议数据
python -B scripts/test-business-extension-ui-browser.py --evidence <worker-output.json>
```

脚本生成新临时 Vite 服务、独立 Chrome 页面和浏览器存储，输出逐项 PASS、截图与结果 JSON；不操作用户桌面，不安装或卸载真实扩展。若报告协议、字段、来源路径、选区身份、启停或任务契约改变，自动断言会失败。
