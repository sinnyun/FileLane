import type { PluginManifest } from '@core/kernel/types';

export const featurePhotowallManifest: PluginManifest = {
  id: 'feature-photowall',
  name: 'PhotoWall Streaming & Omni-Search',
  version: '0.1.0',
  category: 'feature',
  description:
    'Streams indexed filesystem entries into a spatial photo wall with grid/masonry layouts, archive expansion, and instant omni-search.',
  defaultEnabled: true,
};
