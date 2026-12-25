import type { PluginManifest } from '@core/kernel/types';

export const uiThemeManifest: PluginManifest = {
  id: 'ui-theme',
  name: 'Tailwind Theme',
  version: '0.1.0',
  category: 'ui',
  description:
    'Tailwind CSS theme presets, semantic CSS variables, accent color and radius configuration for the shell and canvas.',
  defaultEnabled: true,
};
