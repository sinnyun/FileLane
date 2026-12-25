import type { PluginManifest } from '@core/kernel/types';

export const featureLineageTrackerManifest: PluginManifest = {
  id: 'feature-lineage-tracker',
  name: '血缘与版本追踪',
  version: '0.1.0',
  category: 'feature',
  description:
    '版本树的数据血缘高亮：从选中项向上下游遍历关系图，淡化无关节点并标记完整的前驱/后继链路。',
  defaultEnabled: true,
};
