import type { FrontendPluginDefinition } from '@core/kernel/types';
import { ReactFlowWorkspace } from './components/ReactFlowWorkspace';
import { workspaceReactFlowManifest } from './manifest';

export const workspaceReactFlowPlugin: FrontendPluginDefinition = {
  manifest: workspaceReactFlowManifest,
  apply(ctx) {
    ctx.effect(() =>
      ctx.workspace.registerWorkspace(workspaceReactFlowManifest.id, {
        id: workspaceReactFlowManifest.id,
        label: workspaceReactFlowManifest.name,
        component: ReactFlowWorkspace,
      }),
    );
  },
};

export { workspaceReactFlowManifest } from './manifest';
export type {
  CanvasFlowEdge,
  CanvasFlowNode,
  CanvasItemNodeData,
  ContainerSize,
  ExpandArchiveHandler,
  RfViewportInput,
} from './types';
export { computeViewportBounds, toFlowEdges, toFlowNodes, toViewport } from './logic/converters';
