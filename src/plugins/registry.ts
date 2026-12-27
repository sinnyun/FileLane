import { workspaceLibraryPlugin } from '@plugins/workspace-library';
import type { FrontendPluginDefinition } from '@core/kernel';
import { featureAutoLayoutPlugin } from '@plugins/feature-auto-layout';
import { featureCanvasProfilePlugin } from '@plugins/feature-canvas-profile';
import { featureFileRelationCardPlugin } from '@plugins/feature-file-relation-card';
import { featureFlowAssistPlugin } from '@plugins/feature-flow-assist';
import { featureFolderContainerPlugin } from '@plugins/feature-folder-container';
import { featureLayerGizmoPlugin } from '@plugins/feature-layer-gizmo';
import { featureLineageTrackerPlugin } from '@plugins/feature-lineage-tracker';
import { featureLodSchedulerPlugin } from '@plugins/feature-lod-scheduler';
import { featurePhotowallPlugin } from '@plugins/feature-photowall';
import { featureProjectIntelligencePlugin } from '@plugins/feature-project-intelligence';
import { featureStageWorkflowPlugin } from '@plugins/feature-stage-workflow';
import { featureWebHostBridgePlugin } from '@plugins/feature-web-host-bridge';
import { uiDialogsPlugin } from '@plugins/ui-dialogs';
import { uiInspectorPlugin } from '@plugins/ui-inspector';
import { uiQuicklookPlugin } from '@plugins/ui-quicklook';
import { settingsPlugin } from './ui-settings';
import { uiThemePlugin } from '@plugins/ui-theme';
import { workspaceReactFlowPlugin } from '@plugins/workspace-reactflow';

export const BUILTIN_FRONTEND_PLUGINS: readonly FrontendPluginDefinition[] = [
  workspaceReactFlowPlugin,
  workspaceLibraryPlugin,
  featureLodSchedulerPlugin,
  featurePhotowallPlugin,
  featureWebHostBridgePlugin,
  featureFlowAssistPlugin,
  featureCanvasProfilePlugin,
  featureStageWorkflowPlugin,
  featureAutoLayoutPlugin,
  featureLayerGizmoPlugin,
  featureLineageTrackerPlugin,
  featureFolderContainerPlugin,
  featureProjectIntelligencePlugin,
  featureFileRelationCardPlugin,
  uiDialogsPlugin,
  uiInspectorPlugin,
  uiQuicklookPlugin,
  settingsPlugin,
  uiThemePlugin,
];
