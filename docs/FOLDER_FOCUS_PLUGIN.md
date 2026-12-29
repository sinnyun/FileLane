# 文件夹焦点区

**现行（0.1.3）**。这是手动标记当前在做的文件的可选插件，每个文件夹独立记录标记。与 [真实文件夹聚焦浏览及反向标签](BROWSER_CANVAS_FOLDER_REFERENCE.md) 不同：上方焦点区是文件筛选布局，物理文件夹「聚焦」是临时真实浏览浮层；它们不互相改变保存状态。此插件不是自动推荐器。

## 怎么用

1. 将普通文件或当前选择的一组文件从下部内容区拖到该分区标题下方的「焦点区」条。焦点区自动展开，标记文件只在上部显示。标记不移动/复制磁盘文件。
2. 在上下两区分别滚动，有真实溢出的区域在头尾仍接管普通滚轮，无溢出的区域可缩放画布；Ctrl/Meta+滚轮显式缩放画布。网格内独立空白框选、取消和边缘滚动沿用同一文件选择规则，标题拖动父节点。向下拖动横分隔线增高焦点区，向上缩短；焦点在分隔线上时方向键调高低（Shift 加大步幅），双击恢复默认。缩略图和文件卡能力由同一文件夹组件提供。
3. 点「✓」或把文件拖回同一分区下部，只解除焦点标记。点「收起」保留所有标记与高度。把焦点文件拖到工作台其它分区的主内容区仍需明确选择复制/移动，拖画布空白创建原文件引用。关系模式下原文件端点不变，选择/关系/文件拖拽相互隔离。别的文件夹的焦点区不接受其文件标记。
4. 「设置」→「插件管理」→「前端插件」→「文件夹焦点区」可整项停用。关闭后分栏、上方折叠条和标记过滤一起消失；未被其它规则折叠的文件全部回普通内容区。打开插件恢复此前标记与区域高度。工作台分区保持原尺寸和坐标。

## 数据边界与旧项目

- 保存旧字段 `workingFiles`（文件引用）、`workingOpen` 与 `workingWidth`，不重新创建文件、目录、节点或关系。Windows 路径大小写与分隔符归一后按绝对路径匹配；无路径时按 ID 匹配。
- 新字段 `workingHeight` 保存用户调整的高度。旧项目未有该字段时，按旧宽度的 75% 给出安全初始高度；首选高度限制 80–420，当前可见分栏约束至宿主高度的 56% 以内，原 `workingWidth` 不修改。主工作台无需改变尺寸；普通自由文件夹若打开时不足 220px 高才显式增高，收起时不改大小。焦点区滚动与下方不共享，网格/列表展开重开保持当前组件会话内焦点滚动位置；焦点区滚动尚不跨项目冷启动持久化。
- 真实文件重命名、移动由既有磁盘同步更新引用。焦点标记不触发文件操作；没有自动扫描热度或自动推荐。
- [插件入口](../src/plugins/feature-folder-focus/index.ts) 仍通过 Cordis 发布可选 `folderPane`；插件 [manifest](../src/plugins/feature-folder-focus/manifest.ts) ID 保持不变。[共享合同](../src/shared/folderPane.ts) 仅暴露面板摆放、文件集合、手势和展示能力；[标记和迁移](../src/plugins/feature-folder-focus/logic/workingFiles.ts)、[面板](../src/plugins/feature-folder-focus/components/WorkingPane.tsx) 和 CSS 属于独立插件。

## 定向验证

在 FileLane 根目录运行：

```powershell
bun run test:web src/plugins/feature-folder-focus/logic/workingFiles.test.ts src/plugins/__tests__/folder-focus-runtime.test.tsx src/plugins/__tests__/node-lock-and-drag.test.ts src/plugins/__tests__/folder-grid-selection.test.tsx
```

覆盖老数据兼容、横分隔方向、键盘高度调整、折叠/恢复及各文件视图、插件开关、焦点拖回和原文件引用。Windows 手验时请使用隔离合成文件夹，不用重要文件试拖动。

