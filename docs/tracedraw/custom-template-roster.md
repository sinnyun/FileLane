# 用自定义模板与 Excel 名单生成单页可编辑图稿

自定义模板批量生产不要求打开项目。模板变量来源于你选择的 **公共档案 .tdraw 母版 + 顶级 TPL_ 分组**，不限制姓名、公司等固定字段。重复的同名文字或图片槽位只需要填一次，生成时替换组内全部同名位置。

## 新版工作室操作顺序

1. 在公共档案登记自己的 TraceDraw 母版并扫描槽位。需要替换的文字对象使用 `$自定义字段名` 或 `@text:自定义字段名`，位图使用 `@image:自定义字段名`。每种样式放在独立顶级 `TPL_` 分组中。修改母版后重新扫描。
2. 打开 **工作室 → 模板建项 → 模板批量生产**。左侧搜索、选中模板或收藏常用母版。已选母版的实际缩略图在后台按需生成并缓存；未缓存的其他项显示文件类型，避免扫描整个模板库。需要新建普通 CDR、PSD、TraceDraw 草稿时切换另一分页「普通画稿」。
3. 中央「共用变量」一次填入所有行共用的内容（会议、Logo、活动等）。名字与图片类型只是初始提示，不限制你的模板：任意变量均能在「逐行字段」中设为共用；共用区右上「逐行」可改回逐行编辑。设为共用时使用当前选中行的值；改回逐行可继承共用值。
4. 直接用下方变量表增删或编辑每件物料；也能点击「导入 Excel / CSV」选择 **.xlsx / .csv / .tsv** 文件，自动匹配表头。或点「粘贴表格」，直接从 Excel 复制数据。若表头不能匹配，勾选「指定首行为表头」并在对应列下拉中手动指定变量，或明确选择忽略列；有错会标出行号，整份修正后再导入。导入替换当前模板的整份名单，不生成多余空样板。其他母版的已录入数据不受影响。
5. 可分别勾选行用于批量修改、勾选行是否参与生成；它们是两个独立操作。选中多行后，选择某一变量、填写统一值，点击「应用到选中行」。表格标题可拖宽或用方向键调整。空字段提示与母版默认值可见；母版原文和图像不因留空被删除。左右分栏可拖动、双击恢复或键盘调节；空间较小时优先保留中间表格。切换模板或普通画稿时保留先前录入的本次工作台数据。
6. 右侧实时显示 TraceDraw 原生校样；单件校样随选中/编辑行更新，整页模式显示所有启用行。下方「拼版设置」可自动计算列数或手动调节列数、横/纵间距和页边距（毫米），预览与生成使用同样的配置。默认自动列数。可以适应画布、放大缩小；正在更新时保留上一次图像并明确标注，失败可重试。
7. 底部输入 **批次文件名**（独立于表格里的记录名称）。选「独立目录」和「选择输出文件夹」，点「一键批量生成」。取消目录选择不会生成，也不会丢失录入。点击结果「打开成品」或者「打开文件夹」。如选择「当前项目」，则使用项目的 `02_平面设计文件`，只有项目模式登记计划物料。生成的是一份单页 `.tdraw` 文件，文件名冲突自动添加编号，母版绝不被修改。

## 桌卡例子

选“三角会议桌卡 A4 / TPL_三角桌卡_A4”，在共用区设置一次 Logo 和会议名称，粘贴以下两列（Tab 分隔）：

```text
姓名	公司
林晓	青山设计
周宁	海风文化
```

两人分别排入同一图稿页，桌卡两个正反面均自动赋值；无须复制行。奖状、邀请函、指引牌、产品标签等模板的列则由各自实际变量决定，完全不必含姓名或公司。页面会按数量自然扩展，非把多个 A4 成品缩进一张 A4 纸。

## 边界

- 每次名单、独立输出和实际单页预览最多 200 条。旧普通画稿工作流与其原有大拼版生成规则仍独立保留。
- XLSX 在本机读取，使用首个可见工作表，支持文本、数字、共享字符串及保存的公式结果；不运行 Excel 公式或宏。旧版 .xls 可另存为 .xlsx/CSV 或从 Excel 复制。若工作簿含日期、前导零等依赖 Excel 格式的显示值，复制粘贴列显示文字能保留显示格式。24 MB 文件上限和工作表列数上限保护导入性能。
- 现有 TraceDraw 原生母版扫描和替换支持文本与图片；颜色等编辑控件可在支持的槽位类型中使用，但不会擅自替换未被母版声明的设计属性。
- 校样是实际后台渲染，不是完整编辑器；保留数据是本次工作台会话，关闭程序前需要将成品保存。母版和真实源文件不改变。

## 实现与定向回归

参考 LocalFolio 的 `plugins/workspace-tracedraw-ui/src/components/BatchTemplateView.tsx`（表头映射、默认值、行选中和单页布局）、`plugins/workspace-tracedraw-host/src/style-library.ts`（迭代变量与去重）及 `batch-document.ts`（重复实例化）。FileLane 使用现有共享文件视图/主题图标、StudioPanel、WorkspaceFrame 三列组件和旧引擎，功能拆分为 `BatchWorkbench`、`BatchTemplateLibrary`、`TemplateVariableGrid`、`BatchLivePreview`、`BatchDataImport`、`batchWorkbenchModel`、`readWorkbook` 与已有 `rosterImport`。

```powershell
bun run typecheck
bun run guard:plugins
bun x vitest run src/plugins/__tests__/feature-project-scaffold.test.tsx src/plugins/__tests__/scaffold-roster-import.test.ts src/plugins/__tests__/scaffold-standalone-ui.test.tsx src/plugins/__tests__/template-variable-grid.test.tsx src/plugins/__tests__/batch-template-library.test.tsx src/plugins/__tests__/scaffold-live-preview.test.tsx src/plugins/__tests__/batch-workbench-model.test.ts src/plugins/__tests__/scaffold-workbook-import.test.ts
```
