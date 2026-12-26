import type { PluginManifest } from '@core/kernel/types';

export const featureStageWorkflowManifest: PluginManifest = {
  id: 'feature-stage-workflow',
  name: '阶段工作流与泳道',
  version: '1.0.0',
  category: 'feature',
  description: '提供 00→05 阶段推进、分支创建以及架构泳道框架计算',
  defaultEnabled: false,
};
