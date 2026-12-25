import type { FrontendPluginDefinition } from '@core/kernel';
import { featureLayerGizmoPlugin } from '@plugins/feature-layer-gizmo';
import { featureLodSchedulerPlugin } from '@plugins/feature-lod-scheduler';
import { featurePhotowallPlugin } from '@plugins/feature-photowall';
import { uiInspectorPlugin } from '@plugins/ui-inspector';
import { uiQuicklookPlugin } from '@plugins/ui-quicklook';
import { workspaceReactFlowPlugin } from '@plugins/workspace-reactflow';

export const BUILTIN_FRONTEND_PLUGINS: readonly FrontendPluginDefinition[] = [
  workspaceReactFlowPlugin,
  featureLodSchedulerPlugin,
  featurePhotowallPlugin,
  featureLayerGizmoPlugin,
  uiInspectorPlugin,
  uiQuicklookPlugin,
];
