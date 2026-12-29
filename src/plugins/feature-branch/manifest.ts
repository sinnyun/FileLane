import type { PluginManifest } from '@core/kernel/types';

export const featureBranchManifest: PluginManifest = {
  id: 'feature-branch',
  name: '复制创建分支',
  version: '1.0.0',
  category: 'feature',
  description: '在右键菜单中提供创建分支并连接原节点的操作',
  defaultEnabled: false,
};
