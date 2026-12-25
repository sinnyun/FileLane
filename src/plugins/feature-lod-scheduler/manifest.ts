import type { PluginManifest } from '@core/kernel/types';

export const featureLodSchedulerManifest: PluginManifest = {
  id: 'feature-lod-scheduler',
  name: 'LOD 视口调度器',
  version: '0.1.0',
  category: 'feature',
  description: '基于 R 树空间剔除、缩放感知的 LOD 调度以及 LRU 内存池。',
  defaultEnabled: true,
};
