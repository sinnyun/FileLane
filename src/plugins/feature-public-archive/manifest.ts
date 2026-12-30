import type { PluginManifest } from '@core/kernel/types';

export const publicArchiveManifest: PluginManifest = {
  id: 'feature-public-archive',
  name: '全局档案',
  version: '0.1.0',
  category: 'feature',
  description: '将素材、CDR / TraceDraw 模板和配色保存在指定文件夹，按分组和标签管理，跨项目引用或复制。',
  defaultEnabled: true,
};
