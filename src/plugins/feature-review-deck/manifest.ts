import type { PluginManifest } from '@core/kernel/types';

export const reviewDeckManifest: PluginManifest = {
  id: 'feature-review-deck',
  name: '审阅编排台与合 PDF',
  version: '0.1.0',
  category: 'feature',
  description:
    '无泳道网格审阅台：按导图命名自动聚成版本堆叠槽位，支持替换封面、调序、自动导图并合成为 ≤19MB 的 A3 PDF。',
  defaultEnabled: true,
};
