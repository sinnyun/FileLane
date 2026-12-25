import type { PluginManifest } from '@core/kernel/types';

export const uiInspectorManifest: PluginManifest = {
  id: 'ui-inspector',
  name: '属性检查器',
  version: '0.1.0',
  category: 'ui',
  description: '右侧边栏检查器，用于显示工作区摘要、项目属性及批量操作。',
  defaultEnabled: true,
};
