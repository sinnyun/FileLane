# 通用浮动面板：使用与后续接入

**状态：0.1.3 之后的新开发工作区功能，尚未发布。** 这是实际新增通用底座、设置面板和物理文件夹聚焦浮层的接口说明。未接入的面板仍使用原实现，后文迁移清单是建议，不是完成声明。已发布 0.1.3 的历史操作及证据以 [文档中心](README.md) 对应基线为准。

## 1. 用户怎样操作

目前接入两个面板，使用方式相同，但关闭和作用范围保持各自原来的语义。

| 面板 | 开启方式 | 初次优选尺寸（CSS px） | 最小优选尺寸 | 当前作用范围 |
| --- | --- | --- | --- | --- |
| 设置 | 标题栏设置按钮 | 780 × 650 | 400 × 280 | 应用窗口的原生模态 |
| 聚焦文件夹 | 画布实际文件夹「聚焦」 | 1180 × 800 | 420 × 300 | 画布工作区的浏览浮层 |

- 拖面板标题空白可移动；标题里的搜索输入框、下拉、链接、按钮等不会误触拖动。
- 鼠标到面板四条边或四个角可以调整宽高，拖动一侧时相对边保持位置。窗口太小会自动适配可见区域，最小优选尺寸不是强行让面板溢出窗口的限制。
- 松开鼠标提交新的尺寸和位置；拖动/调整过程中按 Esc、指针取消、窗口失焦或边界突变时取消手势，恢复先前几何。拖动时的中间尺寸不反复落盘。
- 再按 Esc 或点关闭按钮按原面板规则关闭。设置仍允许原生模态背景关闭；文件夹聚焦默认不因点其他位置而关闭。
- 下一次打开面板优先恢复上次确认的几何。应用变小或工作区临时变窄会在现有区域自动收缩，之后变大可以恢复原保存偏好；临时自动适配不覆盖原始偏好。
- 聚焦面板内仍然使用真实文件浏览器。拖动面板、改变尺寸或关闭时不把外部画布节点、相机和手动焦点标记当作面板几何一起改变。明确执行的文件操作仍走既有文件工具，不是只读演示。

当前底座没有停靠、固定置顶、最小化或最大化按钮；这些可后续单独开发，不能当成已提供的功能。

## 2. 共用底座和实际边界

| 代码 | 职责 |
| --- | --- |
| [core/floating-panel/index.ts](../src/core/floating-panel/index.ts) | 对外 React 组件、服务、几何类型 |
| [FloatingPanel.tsx](../src/core/floating-panel/FloatingPanel.tsx) | 统一壳、拖动、八方向调整、键盘、关闭请求、焦点、Portal 和监听清理 |
| [geometry.ts](../src/core/floating-panel/geometry.ts) | CSS 像素几何，默认 8 px 安全边距、居中、最小尺寸约束、相对边固定 |
| [service.ts](../src/core/floating-panel/service.ts) | `ctx.floatingPanels`；稳定面板 ID 的几何偏好、当前打开顺序和交互置顶 |
| [floating-panel.css](../src/core/floating-panel/floating-panel.css) | 通用标题、内容槽、关闭钮、边框、调整热区和背景，沿用应用主题变量 |
| [设置接入](../src/plugins/ui-settings/components/Settings.tsx) · [聚焦接入](../src/plugins/workspace-reactflow/components/FolderBrowserOverlay.tsx) | 业务内容、开关状态、专用样式和关闭处理，不再各自实现拖拽/缩放 |

共享底座在 [FrontendKernel](../src/core/kernel/kernel.ts) 常驻，通过 [Cordis 类型](../src/core/kernel/types.ts) 暴露给所有合法调用方。它不依赖另一个业务插件，不参加独立插件启停。迁移一个面板不应复制另一面板源码或建立第二套全局层级服务。

### 模态与范围选择

| `mode` | 推荐 `scope` | 行为 |
| --- | --- | --- |
| `native-modal` | `window` | 浏览器原生 `dialog.showModal()` 顶层，阻止背景操作，保留原生取消语义和焦点约束；默认可点 backdrop 关闭 |
| `overlay` | `parent` 或 `window` | 普通 DOM 浮层，有背景遮罩，阻止其覆盖区域的事件穿透，并在该面板内处理 Tab/Shift+Tab；默认不点背景关闭。适用于真实文件浏览、需要普通 DOM Portal 的右键菜单等 |
| `modeless` | `window` 或 `parent` | 非模态。面板自身接收交互，面板以外可操作原视图，不设置同样的 Tab 限制；多个非模态面板由服务按交互顺序提升层级 |

`scope="window"` 以应用视口 CSS 像素定位，普通层用 body Portal；`scope="parent"` 以容器尺寸定位并观察尺寸变化，调用者应把它放入正确的有定位边界的宿主，不要直接挂在随 React Flow 世界坐标缩放的节点内部。聚焦面板由画布工作区承载，尺寸不是世界坐标。

原生模态使用浏览器 top layer，不是普通 `z-index` 排序。普通 overlay/modeless 由服务管理打开顺序和层级（基准 800）；点击或焦点进入面板会提升相应普通层。两类层级不是同一机制。涉及其他 Portal、右键菜单时保留各自语义，不为抢层级把所有面板改成原生模态。

### 数据保存

使用全局唯一、长期稳定的 `panelId`（例如 `settings`、`focused-folder-browser`），以 `filelane.floatingPanel.<panelId>.v1` 为本机 WebView `localStorage` 键保存：

~~~json
{"x":120,"y":90,"width":920,"height":650}
~~~

这只是几何偏好，不是业务数据或项目内容，不写 `.filelane/project.json`。设置和不同来源的真实文件夹聚焦共用各自面板 ID 的位置及尺寸；聚焦本身的源目录、导航会话与画布项目身份由业务代码处理。读到坏 JSON、无效数字或本机存储不可用时安全回退（首次居中或当前会话几何）；不把坏数据写入项目。

不使用节点 ID、项目路径、用户名或每次打开生成的随机串作为面板 ID，否则将失去同一面板的恢复能力或生成大量无用偏好。当前实现每个稳定 ID 应只挂一个实例；确有多个同时独立的面板时，明确设计不会碰撞的稳定身份。

## 3. 新面板最简接入示例

一个面板最少需要稳定 ID、模式、名称、标题、初始尺寸、内容和关闭回调。不必写拖动、调整、Esc、Portal 或持久化代码。

~~~tsx
import { useState } from 'react';
import type { Context } from 'cordis';
import { FloatingPanel } from '@core/floating-panel';

export function TaskHistoryButton({ ctx }: { ctx: Context }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>任务记录</button>
      {open && (
        <FloatingPanel
          ctx={ctx}
          panelId="task-history"
          ariaLabel="任务记录"
          header={<strong>任务记录</strong>}
          mode="modeless"
          scope="window"
          initialSize={{ width: 700, height: 500 }}
          minSize={{ width: 360, height: 260 }}
          onClose={() => setOpen(false)}
        >
          <div className="task-history-content">这里接入已有任务记录组件</div>
        </FloatingPanel>
      )}
    </>
  );
}
~~~

示例表示未来可接入方式，**没有声称任务记录面板已经迁移**。通常只把现有内容组件放入 `children`，内容 CSS 使用 `flex`、`min-width:0`、`min-height:0` 与业务实际滚动区域。不要再为内容套一层固定宽高、背景遮罩或自己的 pointer resize。

常用可选属性：

| 属性 | 用途 |
| --- | --- |
| `closeOnBackdrop` | 不允许背景点击关闭时显式设 `false`；原生 modal 默认为 true，其他默认 false |
| `onClose` | 请求关闭，调用方检查业务状态后再决定是否卸载 |
| `restoreFocus` | 原打开控件已卸载时返回可聚焦的原视图控件；比如聚焦返回画布源节点 |
| `closeLabel`、`closeAriaLabel`、`closeTitle` | 自定义关闭按钮文本、可访问名称、提示 |
| `className`、`layerClassName`、`headerClassName` | 仅样式扩展，不重新定义共用几何、事件和层级 |
| `panelData`、`layerData` | 添加业务定位和验收所需的稳定 data 属性 |
| `data-panel-no-drag` | 带特殊交互的标题区域明确禁止拖动（标准输入、按钮等已经自动判别） |

测试可使用 `data-floating-panel-id`、`data-floating-panel-drag`、`data-floating-panel-resize="n|ne|e|se|s|sw|w|nw"`；普通浮层另有 `data-floating-panel-layer`。这些选择器由底座提供，不要为每个新面板另外发明拖动入口。

`ctx.floatingPanels.reset(panelId)` 可清除对应几何偏好；准备下一次打开时使用。当前没有统一的用户界面「重置所有浮窗」「停靠」按钮，不能依赖 reset 作为立即改变已挂载面板的实时接口。

## 4. 关闭保护：业务不能丢失

底座只传递关闭请求，不代替业务保存、取消进行中的任务、丢弃未提交表单或结束归档。标题关闭、非手势 Esc、允许时的背景点击都通过同一个 `onClose` 回调。卸载时尽量恢复原来可用焦点，或者调用方提供的 `restoreFocus`。

对于有改动或运行中任务的面板，迁移时保留原有保护，统一封装关闭入口：

~~~tsx
function requestClose() {
  if (isRunning) {
    // 显示现有任务提示或阻止关闭；不直接终止底层任务。
    return;
  }
  if (hasUnsavedChanges) {
    // 进入当前业务的保存/丢弃确认，用户确认后再关闭。
    return;
  }
  setOpen(false);
}

// ...
// <FloatingPanel onClose={requestClose} closeOnBackdrop={false} ... />
~~~

业务方应明确区分“关闭查看窗口”“取消真实操作”“暂停”“隐藏任务进度”；不允许通用壳将它们混为一个动作。必要时登记页面/项目身份，项目切换后停止使用旧回执，不把悬浮窗口关闭当作取消磁盘操作。新的关闭路径、确认路径和焦点恢复需和原入口一起定向测试。

## 5. 推荐迁移顺序（待实现）

优先复用已有内容和状态，不只是把所有界面改成一个浮窗。原本适合作为短暂菜单、确认对话框或系统原生窗口的能力仍保留。

| 优先级 | 面板与源码位置 | 推荐方式及验收要点 |
| --- | --- | --- |
| 已接入 | [设置](../src/plugins/ui-settings/components/Settings.tsx)、[聚焦文件夹](../src/plugins/workspace-reactflow/components/FolderBrowserOverlay.tsx) | 共用底座，不改变现有业务语义或源文件 |
| 第一批 | [任务记录与左侧任务列表](../src/core/shell/TaskPanel.tsx)、[项目库任务记录入口](../src/plugins/workspace-library/components/LibraryWorkspace.tsx) | 增加适合的 modeless 弹出视图，沿用同一 tasks 服务；保留原停靠位置与任务状态，不建立第二套任务。未来若新增停靠切换，应作为底座明确的独立能力，不假装现有 pin/dock API 已有 |
| 第一批 | [收藏管理](../src/core/browser-workspace/components/FavoriteManagerModal.tsx) | 统一几何和关闭，保留排序、编辑、持久化与视图选择 |
| 保留设置入口，不迁移 | [设置中的插件管理](../src/plugins/ui-settings/index.ts) · [应急恢复面板](../src/core/shell/PluginManagerModal.tsx) | 正常使用只从「设置 → 插件管理」进入，不为插件管理新增独立浮动窗口。AppShell 仅在设置标题入口不可用（如设置插件停用）时提供旧的应急恢复入口，避免无法重新启用设置、造成应用管理锁死。此后备入口维持原样 |
| 第二批 | [项目管理](../src/core/shell/ProjectManagerModal.tsx) | 保留打开/关闭项目、待保存状态及确认；关闭浮窗不是关闭项目或强制中断保存 |
| 第二批 | [文件工具](../src/core/file-tools/FileTools.tsx)、[文件传输](../src/core/file-tools/useTransfer.tsx) | 保留执行中状态、取消确认、结果和真实路径边界，不能因拖动标题或关闭面板丢失运行任务 |
| 第二批 | [项目库归档](../src/plugins/workspace-library/components/ArchivePanel.tsx)、[工具管理](../src/plugins/workspace-library/components/ToolsManagerDialog.tsx)、[归档任务进度](../src/plugins/workspace-library/components/WorkflowProgressPanel.tsx) | 明确任务运行期间关闭/停靠/隐藏规则及 UAC 等待反馈、锁定结果与重试；不能用普通模态 backdrop 默默丢掉待确认事务 |
| 可选 | [速览](../src/plugins/workspace-reactflow/components/QuickPeekPopover.tsx)、[关系界面](../src/plugins/feature-lineage-tracker/)、[属性检查器](../src/plugins/ui-inspector/) | 保持原有短暂预览/停靠能力，再评估提供自愿的固定、浮动或停靠切换。固定/停靠机制尚未实现，不能仅替换 CSS 壳 |
| 不替换 | [文件右键菜单](../src/core/file-tools/FileContextMenu.tsx)、删除/迁移等短确认、访问原生菜单和 [系统 QuickLook](SYSTEM_QUICKLOOK.md) | 保留专用交互、明确确认语义或外部系统窗口，不把短菜单与外部窗口变成通用应用内浮窗 |

短搜索建议、tooltip 与上下文菜单原本按锚点或即时位置出现，不应默认持久化成用户浮窗；短确认维持阻断和明确取消，避免与业务保护冲突。

## 6. 复测入口

从项目根目录按需执行（本说明不作为实机验收报告）：

~~~powershell
bun run typecheck
bun run test:web src/core/floating-panel/floating-panel.test.tsx src/plugins/__tests__/folder-browser-focus.test.tsx
bun run guard:plugins
~~~

真实 Windows 界面复验入口：[scripts/test-floating-panels-isolated.py](../scripts/test-floating-panels-isolated.py)。使用隔离合成项目与独立配置，不操作用户真实文件或正在使用的正常实例。应核对：

- 设置与聚焦两块面板的标题拖拽、四边四角调整、边界约束和保存／重开。
- 内容输入、搜索、文件区域拖放、快捷键、右键菜单及相机原样，手势取消不保存、正常关闭与焦点返回。
- 窗口临时变小后的适配以及恢复较大时的偏好；新增非模态面板的独立身份和层级；未来任务型面板明确的关闭保护。

本次没有将真实 Windows 验收结果提前写入文档；后续验收通过后单独记录对应版本、截图、真实测试与未覆盖边界。

本阶段真实 Windows/Tauri 验收结果、三张合成面板证据及复跑说明：[实机验收记录](floating-panels-evidence/README.md)。
