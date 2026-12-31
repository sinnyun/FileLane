import type { PluginManifest } from '@core/kernel/types';

export const extensionHostManifest: PluginManifest = {
  id: 'feature-extension-host',
  name: '功能扩展宿主',
  version: '0.1.0',
  category: 'feature',
  description: '安装和管理独立发布的 FileLane 功能扩展包。',
  defaultEnabled: true,
};
