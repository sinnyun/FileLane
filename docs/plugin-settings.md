# 插件设置

新增工具栏、面板、状态提示或弹窗时遵循[工作空间扩展契约](workspace-architecture.md)。界面图标从 @shared/icons 引入，跟随全局图标主题，不为插件单独实现风格选择器。

在已有的 FrontendPluginDefinition 上声明 settings。内核用 manifest.id 标识分组，在启用时注册、停用时移除。面板按 order 升序排列，默认值为 100。无需在 ui-settings 中增加导入或分支。

```ts
import { toggle } from '@core/services/preference';

export const showLabels = toggle('filelane.example.labels', '显示标签', true);

export const examplePlugin: FrontendPluginDefinition = {
  manifest: exampleManifest,
  settings: { title: '标签', order: 50, fields: [showLabels] },
  apply(ctx) {
    // 保留插件原有逻辑。
  },
};
```

React 组件通过 `const [visible, setVisible] = showLabels.useValue()` 读写同一份状态。非 React 代码可读 `showLabels.value`、调用 `showLabels.change(false)`，或调用 `showLabels.subscribe(listener)` 并保存返回的清理函数。存储键应包含插件命名空间。

- 开关使用 toggle，选择框使用 select，滑块使用 range。选择框与滑块的完整示例见 src/plugins/workspace-library/settings.ts。
- 字段使用动态 value 和 subscribe 同步外部变更。需要服务上下文时可声明 settings(ctx)，见 src/plugins/workspace-reactflow/settings.ts。
- 复杂界面可用 component 接入现有 React 面板，见 ui-theme。需要额外分组时，在 ctx.effect 中返回 ctx.ui.registerSettings 的清理函数。
- 仅影响当前文件、项目或一次操作的参数留在对应操作界面，避免把局部选择写入全局偏好。
