import type { PluginManifest } from '@core/kernel/types';

export const featureLodSchedulerManifest: PluginManifest = {
  id: 'feature-lod-scheduler',
  name: 'LOD Viewport Scheduler',
  version: '0.1.0',
  category: 'feature',
  description: 'R-tree spatial culling, zoom-aware LOD scheduling, and LRU memory pool.',
  defaultEnabled: true,
};
