import type { PluginManifest } from '@core/kernel/types';

export const uiInspectorManifest: PluginManifest = {
  id: 'ui-inspector',
  name: 'Inspector Panel',
  version: '0.1.0',
  category: 'ui',
  description: 'Right sidebar inspector for workspace summary, item properties, and bulk actions.',
  defaultEnabled: true,
};
