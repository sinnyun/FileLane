import type { FrontendPluginDefinition } from '@core/kernel';
import { featureAutoLayoutPlugin } from '@plugins/feature-auto-layout';
import { featureFileRelationCardPlugin } from '@plugins/feature-file-relation-card';
import { featureFlowAssistPlugin } from '@plugins/feature-flow-assist';
import { featureFolderContainerPlugin } from '@plugins/feature-folder-container';
import { featureLayerGizmoPlugin } from '@plugins/feature-layer-gizmo';
import { featureLineageTrackerPlugin } from '@plugins/feature-lineage-tracker';
import { featureLodSchedulerPlugin } from '@plugins/feature-lod-scheduler';
import { featurePhotowallPlugin } from '@plugins/feature-photowall';
import { featureWebHostBridgePlugin } from '@plugins/feature-web-host-bridge';
import { uiInspectorPlugin } from '@plugins/ui-inspector';
import { uiQuicklookPlugin } from '@plugins/ui-quicklook';
import { uiThemePlugin } from '@plugins/ui-theme';
import { workspaceReactFlowPlugin } from '@plugins/workspace-reactflow';

export const BUILTIN_FRONTEND_PLUGINS: readonly FrontendPluginDefinition[] = [
  workspaceReactFlowPlugin,
  featureLodSchedulerPlugin,
  featurePhotowallPlugin,
  featureWebHostBridgePlugin,
  featureFlowAssistPlugin,
  featureAutoLayoutPlugin,
  featureLayerGizmoPlugin,
  featureLineageTrackerPlugin,
  featureFolderContainerPlugin,
  featureFileRelationCardPlugin,
  uiInspectorPlugin,
  uiQuicklookPlugin,
  uiThemePlugin,
];
