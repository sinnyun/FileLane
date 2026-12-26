import type { PluginManifest } from '@core/kernel/types';

export const featureProjectIntelligenceManifest: PluginManifest = {
  id: 'feature-project-intelligence',
  name: '项目智能与折叠',
  version: '0.1.0',
  category: 'feature',
  description: '提供文件夹自带规则（角色/不推断）、只看当前版本折叠与连号图集折叠能力',
  defaultEnabled: true,
};
