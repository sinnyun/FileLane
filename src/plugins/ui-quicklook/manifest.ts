import type { PluginManifest } from '@core/kernel/types';

export const uiQuicklookManifest: PluginManifest = {
  id: 'ui-quicklook',
  name: 'QuickLook (DirectLook)',
  version: '0.1.0',
  category: 'ui',
  description: 'Press Space to preview the selected canvas item in the native QuickLook window.',
  defaultEnabled: true,
};
