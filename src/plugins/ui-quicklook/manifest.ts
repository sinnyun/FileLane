import type { PluginManifest } from '@core/kernel/types';

export const uiQuicklookManifest: PluginManifest = {
  id: 'ui-quicklook',
  name: '快速预览 (QuickLook)',
  version: '0.1.0',
  category: 'ui',
  description: '按空格键在原生快速预览窗口中预览选中的画布项目。',
  defaultEnabled: true,
};
