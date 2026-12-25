import type { PluginManifest } from '@core/kernel/types';

export const featureAutoLayoutManifest: PluginManifest = {
  id: 'feature-auto-layout',
  name: '自动布局引擎',
  version: '0.1.0',
  category: 'feature',
  description:
    '九种自动布局算法：RealFlow 分层/树形/力导向/径向/网格、ELK 嵌套容器、d3-hierarchy 可变尺寸整洁树、entitree-flex 多父节点树以及 dagre 可变尺寸卡片。支持单次可撤销提交与视图自适应。',
  defaultEnabled: true,
};
