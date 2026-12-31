import type { PluginManifest } from '@core/kernel/types';

export const publicArchiveManifest: PluginManifest = {
  id: 'feature-public-archive',
  name: '资产库',
  version: '0.1.0',
  category: 'feature',
  description: '索引本地目录或托管素材副本，按分组和标签管理素材、模板与配色，跨项目引用或复制。',
  defaultEnabled: true,
};
