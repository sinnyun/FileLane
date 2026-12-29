import type { PluginManifest } from '@core/kernel/types';

export const updaterManifest: PluginManifest = {
  id: 'ui-updater',
  name: '软件更新',
  category: 'ui',
  version: '0.1.0',
  description: '手动检查并安装 FileLane 正式版更新',
  defaultEnabled: true,
};
