import type { PluginManifest } from '@core/kernel/types';

export const workspaceReactFlowManifest: PluginManifest = {
  id: 'workspace-reactflow',
  name: 'React Flow 画布',
  version: '0.1.0',
  category: 'workspace',
  description: '基于 React Flow 的无限空间画布，支持视口裁剪与智能连线。',
  defaultEnabled: true,
};
