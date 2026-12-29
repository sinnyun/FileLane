import type { PluginManifest } from '@core/kernel';
export const manifest: PluginManifest = {
  id: 'feature-material-tracks',
  category: 'feature',
  name: '物料轨道看板',
  version: '1.0.0',
  description: '按物料和阶段展示项目文件，支持缩略图、版本预览、筛选和拖放。',
  defaultEnabled: false,
};
