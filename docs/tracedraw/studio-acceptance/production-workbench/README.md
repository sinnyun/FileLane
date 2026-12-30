# 自定义模板批量生产：实际工作台验收

新版工作室将模板库、变量数据和实时校样分为三个可调整宽度的区域。下面的结果来自真实 FileLane 前端和 Rust 后端，并使用实际 TraceDraw `--mcp` 生成可编辑文件，不是概念图。

## 复跑

在 FileLane 项目根目录运行。见 [TraceDraw 工作室验收](../README.md)，先按其说明获取当前代码的 Rust 库测试程序完整路径 `$exe`。系统已有 Python Playwright、Pillow、openpyxl、xlsxwriter、本地 Chromium 和 FileLane 可用的 TraceDraw 即可复跑，不下载软件、不打开桌面程序。

```powershell
# 指定三份原模板的现有路径（亦可预先复制到任意测试目录）。
$fixtures = 'C:\Temp\生产测试母版'
python scripts/test-tracedraw-production-workbench.py --bridge-exe $exe `
  --template "$fixtures\三角会议桌卡_A4.tdraw" `
  --template "$fixtures\荣誉证书_A4横版.tdraw" `
  --template "$fixtures\会议邀请函_A5竖版.tdraw"
```

三份原稿必须包含相应 TPL_ 分组，脚本仅只读复制这些明确指定的文件。在本机 Chromium 与 Playwright 默认版本不同的情况下可追加 `--chromium "已安装的 chrome-headless-shell.exe 完整路径"`。脚本首行输出每次新的隔离目录，`results.json` 记录断言、错误和实际调用；PNG 与生成的 `.tdraw` 同样位于测试目录。不会对用户的公共档案库写入任何内容，不会创建真实项目或修改真实文件。任何测试失败退出码非零。

## 覆盖

- 三份实际母版的动态字段：桌卡 4 个、证书 5 个、邀请函 6 个；切回原模板继续原名单。搜索、收藏筛选及选中后自动生成的真实后台母版缩略图。330 px 左栏搜索输入有效宽度 279 px；1280 宽时竖向母版完整落在 227×82 px 的缩略图框，不裁切。
- 真正的 `.xlsx` 文件导入（文本与数字）；实际浏览器读入 inlineStrings、sharedStrings、UTF-8 BOM CSV、UTF-16 TSV、错误文件及旧 `.xls` 拒绝。损坏的 Excel 导入时，原三行数据不被覆盖。
- 共用字段与逐行字段切换；陌生表头手动映射；表格选择行与参与生成的状态互不影响。只选中 1、3 行批改公司，其它行名称与公司保留。
- 两条工作台分割条实际拖动：左栏 220→330 px，右栏 691→616 px 并双击复位；人物姓名列宽 155→220 px。1280×800 布局经过容器查询修复后，在左栏拖大且批改控件开启的情况下，四行数据全部可见（修复前仅第一行完整可见），内部滚动而非整页横向溢出。1920×1080 亦人工目视校对。
- 单件、整页分别调用真正的 TraceDraw 后台校样，并确认真实 PNG 被应用到当前界面。预览不生成项目文件。
- 逐行记录名称可改为“来宾记录一”，不影响人物姓名；批次文件名称与记录名称完全独立；真实成品一个文件一页，4 张桌卡按 2×2 排版（445×619 mm），每人正反面的姓名、公司、公用会议名称和 Logo 正确替换；728 个唯一对象编号，卡片不重叠、不越界。重复名称生成带 `_1` 后缀的新文件，原文件 SHA256 不变。
- 可以切回普通画稿，原 CDR、PSD 设置入口仍可见。旧项目模式另以 [定向脚本](../../../../scripts/test-tracedraw-studio-visual.py) 验证 19/19，包含不同尺寸布局、预览、项目物料计划去重及重开恢复、实际 PSD 同名保护。见 [旧项目模式最新结果](ordinary-project-results.json)。

## 最终真实截图与结果（24/24）

- [母版库/证书](01-certificate-template.png)、[Excel 导入](02-excel-import.png)、[邀请函](03-invitation-template.png)
- [共用字段](04-common-fields.png)、[粘贴并映射表头](05-paste-mapping.png)、[选中行批改](06-multiselect-edits.png)
- [1920 实况布局](07-workbench-1920.png)、[1280 实况布局](08-workbench-1280.png)
- [单件校样](09-single-proof.png)、[整页校样](10-whole-proof.png)、[生成完成](11-success.png)
- [真实单件 PNG](single-piece-proof.png)、[真实整页 PNG](whole-page-proof.png)、[最终逐项结果](results.json)

**验证边界**：截图是隔离 Chromium 实际前端；原生目录和公共档案文件选择器使用测试适配，真实选择窗、直接打开成品/资源管理器按钮和物理印刷未验证。仅将与测试隔离相关的原生可用性判断启用，公共档案检查、复制、生成和校样由真实生产 Rust 实现执行。未启动 CorelDRAW、Photoshop 或 TraceDraw 桌面窗口。所有姓名、Logo、名单均为合成示例。
