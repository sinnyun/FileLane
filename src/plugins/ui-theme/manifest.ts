import type { PluginManifest } from '@core/kernel/types';

export const uiThemeManifest: PluginManifest = {
  id: 'ui-theme',
  name: 'Tailwind 主题',
  version: '0.1.0',
  category: 'ui',
  description:
    '为外壳与画布提供 Tailwind CSS 主题预设、语义 CSS 变量、强调色和圆角配置。',
  defaultEnabled: true,
};
