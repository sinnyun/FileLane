# 操作图标与主题统一规范

状态：0.1.3 发布之后、2026-12-30 本地开发阶段。图标改造不等于更换操作逻辑，也不是一次全面的 Windows 原生验收。

## 1. 目标和覆盖范围

用户能够通过文字与合适图标一起辨识操作。按钮、菜单栏、折叠菜单、操作浮层、上下文菜单、工作区/面板分页，以及插件动态贡献的实际操作都属于本次整理范围。浏览、项目画布、项目库和设置等工作区均采用同一 Kubai 图标主题基础，不另建图标组件或图标库。

本轮各负责模块按现有 UI 检查并补齐：

| 模块 | 主要覆盖 |
| --- | --- |
| 公共外壳和基础组件 | 顶部项目操作、项目标签/管理/新建、目录树与检查器分页、任务筛选与复制取消、备用空间卡片、封面流显示、共用命令弹层、上下文菜单与可选动态图标。浮动面板关闭/收起、窗口控件本已有图标，保留而不重复加。 |
| 浏览及公共文件浏览 | 导航、排序、分组、显示切换、搜索范围、过滤、收藏、文件操作、文件预览及浏览工作区菜单。 |
| 项目画布与节点 | 画布工具、节点/分区交互、关系与关联、节点和画布上下文操作、各具体功能插件的命令及面板。 |
| 项目库 | 库管理、项目及索引筛选、归档/路径/锁定/维护操作、任务与记录、数据面板操作。 |
| 设置、系统及辅助插件 | 设置页签、操作按钮、更新与应用管理、系统预览等各自功能入口。 |

## 2. 共用图标主题，不另实现一套

唯一图标导入入口是 `@shared/icons`（源：`src/shared/icons.ts`），使用项目已安装的 Kubai React 组件和 `src/shared/iconTheme.ts` 中的 `themedIcon` 获得线性、填充、双色、分层彩色主题切换机制。

本轮在已有共享目录中补齐 `TagIcon`、`HistoryIcon`、`ListChecksIcon`、`FilterIcon`、`ClockIcon`。它们分别使用本地 Kubai 的 `tag`、`history`、`list-checks`、`filter`、`clock` 的 line、duotone 和 color 的实际导出，没有引入新的依赖、手绘 SVG、emoji 或字符图标。线性图库中的填充变体由 Kubai 自身负责：开放路径如历史、任务清单、筛选没有可填充封闭区域时，线性与填充可以保持相同轮廓，不应造出假填充。

技术约定：

- 普通工具栏、命令项、分页采用 14–16px 的语义图标；现有更紧凑的窗口/状态/迷你按钮按对应基础控件尺寸，不为增加图标放大整块布局。
- 优先同作用用相同图标，如新增用 Plus/FolderPlus、保存用 Save、复制用 Copy、归档用 Archive、预览用 Eye。动作不同则按具体语义选用，不能全部替换成无意义图标。
- 已经含语义图标的 JSX label/控件，不再重复添加同一图标。装饰图标应有 `aria-hidden="true"`（Kubai 自身默认处理；必要时显式设置）。纯图标控件必须仍有具体 `aria-label`，并尽量保留可见 tooltip/title。文字按钮保留已有文字、功能状态和按键提示，图标不应改变它的可访问名称。
- 禁用、选中、勾选、危险动作、主题色、焦点状态仍由既有逻辑和 CSS 决定。不要用图标替换确认、授权或权限状态；删除、退档、解锁等危险操作仍保留现有提示、禁用条件及确认路径。
- 不凭中文/英文显示标签在运行时猜配图标。使用动作语义或稳定注册 ID 对应的明确图标声明。不要为了通过审计无条件插入统一默认图标。

## 3. 开发时如何加入动作图标

普通按钮继续使用现有按钮和 UX 样式：

```tsx
import { SaveIcon } from '@shared/icons';

<button type="button" className="fl-btn" onClick={save}>
  <SaveIcon size={14} aria-hidden="true" /> 保存
</button>
```

纯图标按钮仍明确名称与鼠标提示：

```tsx
<button type="button" className="fl-btn"
  aria-label="保存项目" title="保存项目" onClick={save}>
  <SaveIcon size={14} aria-hidden="true" />
</button>
```

通用命令菜单 `src/core/shell/WorkspaceControls.tsx` 的 `CommandMenu` 新增可选 `icon?: ReactNode`；不破坏原有 `label`、`name` 或菜单行为。内部以独立的 aria-hidden 包裹图标，保留末尾展开箭头（紧凑模式依现有样式）：

```tsx
<CommandMenu label="排序与分组" icon={<LayersIcon size={14} />} popover>
  <button type="button" onClick={sort}>
    <ArrowDownIcon size={14} aria-hidden="true" /> 降序
  </button>
</CommandMenu>
```

如果原有 label 已含图标，仍可沿用该 JSX，不同时设置 icon。菜单名称、title、既有关闭与键盘行为不应丢失。

### 插件声明

`src/core/services/ui.service.ts` 新增公共 `UiIcon = ComponentType<{ size?: number }>`。以下 UI 槽可以明确声明图标组件（声明组件本身，不是 JSX 节点）：

| 动态注册声明 | 图标属性及作用 |
| --- | --- |
| `ToolbarActionSlot` | `icon?` 指示弹出工具动作；`groupIcon?` 指示分组菜单。直接 render 普通按钮时仍由按钮自身提供图标。 |
| `WorkspaceContribution` | `icon?`、`groupIcon?` 供为多个 toolbar 贡献集中显示的共享 `WorkspaceScope` 菜单消费。只有单条贡献直接渲染时，继续使用该组件自身的图标。 |
| `ContextMenuItemSlot` | `icon?` 在共享右键菜单呈现；和 `isChecked` 的勾选状态兼容。 |
| `SidebarPanelSlot`、`LeftTreeTabSlot` | `icon?` 为对应动态页签显示。 |
| `SettingsSection` | `icon?` 为设置分类显示；插件通过既有 settings 声明传入。 |

例如：

```ts
import { LinkIcon } from '@shared/icons';

ctx.effect(() => ctx.ui.registerContextMenuItem({
  id: 'my-feature.open-links',
  label: '查看关联',
  icon: LinkIcon,
  group: 'inspect',
  onSelect: (ids) => openLinks(ids),
}));
```

动态菜单组应由注册方明确给出合适的 `groupIcon`；不要按翻译文本解析含义。可选属性是兼容现有插件接口的选择，不是鼓励遗漏新动作图标；不应修改原有 plugin registration/dispose 生命周期。

## 4. 不适合额外图标的控件

本任务不要求为了形式统一破坏原生输入和实际内容：

- 原生 `select` 的 option 不能可靠插入真实 SVG；不伪造字符/emoji 替代。保留原生可访问选择行为，若需要标识其含义，只在外部 label/控制组添加合适主题图标。
- checkbox/radio、开关、range 滑块、滚动条、分隔线、纯拖动手柄等已具有标准控制形状；不为每个选择值、滑块刻度或把手附加不相关图标。
- 颜色色板、文件缩略图、预览图、画布节点端口/连线、选择框、几何缩放/绘图等是内容或直接交互绘制；不要在真正图形内容上用按钮图标覆盖。若对应明确操作（例如复制颜色值），可在可用空间的旁边加操作图标，但不改变颜色本身。
- 已带图标的按钮、图标库预览与动态组件不会重复添加。纯展示文本、状态数字、非交互标题不是遗漏操作图标。

## 5. 审计和验证边界

本轮只读代码审计的动态操作范围为生产插件中匹配 `registerToolbarAction`、`registerWorkspaceContribution`、`registerSidebarPanel`、`registerLeftTreeTab`、`registerContextMenuItem` 的 53 处源码调用；它不是所有界面按钮总数。审计确认菜单作用域、选区条件、已有组件直接 render 的图标或显式注册、以及非按钮的 dialog 区域。额外检查静态命令标题及可独立辨识的实际操作 JSX；动态内容和原生控件按上述例外处理，禁止把搜索文本正则当作无遗漏测试。

公共层定向测试覆盖 `CommandMenu` 的真实图标及可访问名称、动态工作空间分组菜单显式图标、五个新增共享图标四主题的真实渲染、原有项目模式、目录树、上下文菜单、任务、浮动面板和封面流的回归。新的五图标模式检查保留 Kubai 原始路径，区分有填充面与开放线条。未来可按以下入口复跑公共层：

```powershell
bun x vitest run src/core/__tests__/workspace-frame.test.tsx
bun x vitest run src/core/__tests__/context-menu.test.tsx src/core/__tests__/browse-and-project-mode.test.tsx src/core/__tests__/folder-tree-sidebar.test.tsx src/core/__tests__/task-panel-and-thumbs.test.ts
bun x vitest run src/shared/__tests__/file-cover-flow.test.tsx src/core/floating-panel/floating-panel.test.tsx
bun run guard:plugins
```

整合验收：TypeScript 类型检查通过，22 个相关 Vitest 测试文件共 168/168 通过。隔离 Chromium 运行真实前端，使用合成数据验证 98 项代表性图标样本：浏览/菜单 53、设置 11、项目画布 14、项目库 20，全部通过。原始记录、截图和复测说明见 [action-icons-evidence](action-icons-evidence/)。仓库根目录复跑入口为 `python -B scripts/test-action-icons-browser.py`。

本次是分模块实现和定向回归，不能据此宣称所有按钮都在 Windows 实机逐项点击。遇到新插件、窄窗口、主题、图标与文字叠加、面板状态变化等，应补充对应模块定向测试并实屏复查；新 UI 按 [工作空间布局与共享文件浏览](WORKSPACE_CHROME.md) 使用隔离入口。不要为了验证图标强制关闭或重启用户的实际 FileLane。
