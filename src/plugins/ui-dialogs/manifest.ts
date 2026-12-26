import type { PluginManifest } from '@core/kernel/types';

export const uiDialogsManifest: PluginManifest = {
  id: 'ui-dialogs',
  name: '节点与连线弹窗',
  version: '1.0.0',
  category: 'ui',
  description: '提供节点重命名（含磁盘同步）与连线标签编辑模态框，由内核事件驱动',
  defaultEnabled: true,
};
