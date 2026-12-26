import type { PluginManifest } from '@core/kernel/types';

export const featureFileRelationCardManifest: PluginManifest = {
  id: 'feature-file-relation-card',
  name: '文件关系卡片（Schema 端口）',
  version: '0.1.0',
  category: 'feature',
  description:
    '将文件项转换为带行级标签端口的结构化 Schema 卡片（图层、标签、引用、导出），并校验字段级端口连接。',
  defaultEnabled: false,
};
