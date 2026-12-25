import type { PluginManifest } from '@core/kernel/types';

export const workspaceReactFlowManifest: PluginManifest = {
  id: 'workspace-reactflow',
  name: 'React Flow Canvas',
  version: '0.1.0',
  category: 'workspace',
  description: 'Infinite spatial canvas powered by React Flow with viewport culling.',
  defaultEnabled: true,
};
