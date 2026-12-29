import type { PluginManifest } from '@core/kernel/types';

export const appManagerManifest: PluginManifest = {
  id: 'feature-app-manager',
  name: '应用与工具管理',
  version: '0.1.0',
  category: 'feature',
  description:
    '统一管理归档工具（zpaqfranz / WinFsp）、CDR 工具（TraceDraw）与外部 GitHub / 官方软件的下载、更新、启动与存放设置。',
  defaultEnabled: true,
};
