import type { PluginManifest } from '@core/kernel/types';

export const uiQuicklookManifest: PluginManifest = {
  id: 'ui-quicklook',
  name: '快速预览 (QuickLook)',
  version: '0.1.0',
  category: 'ui',
  description: '使用 Windows 系统 QuickLook 预览选中的真实文件；内置图片查看仍独立保留。',
  defaultEnabled: true,
};
