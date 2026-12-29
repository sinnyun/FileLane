import type { PluginManifest } from '@core/kernel/types';

export const publicArchiveManifest: PluginManifest = {
  id: 'feature-public-archive',
  name: '项目公共档案',
  version: '0.1.0',
  category: 'feature',
  description:
    '应用级跨项目快捷档案（Logo/素材、脚本化 CDR 模板母版、配色方案），支持一键引用或复制到当前项目并自动补齐节点元数据。',
  defaultEnabled: true,
};
