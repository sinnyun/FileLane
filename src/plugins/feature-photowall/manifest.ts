import type { PluginManifest } from '@core/kernel/types';

export const featurePhotowallManifest: PluginManifest = {
  id: 'feature-photowall',
  name: '照片墙流式加载与全局搜索',
  version: '0.1.0',
  category: 'feature',
  description:
    '将已索引的文件系统条目流式加载到空间照片墙中，支持网格/瀑布流布局、压缩包展开与即时全局搜索。',
  defaultEnabled: true,
};
