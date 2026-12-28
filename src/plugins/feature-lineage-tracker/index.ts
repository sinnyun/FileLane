import type { FrontendPluginDefinition } from '@core/kernel/types';
import { BottomLineageOverlay } from './components/BottomLineageOverlay';
import { LineageOverlay } from './components/LineageOverlay';
import {
  createLineagePanelApi,
  disposeLineagePanelApi,
} from './logic/panelStore';
import {
  disposeLineageRecord,
  recomputeLineage,
  setLineageRecord,
} from './logic/store';
import { featureLineageTrackerManifest } from './manifest';

export const featureLineageTrackerPlugin: FrontendPluginDefinition = {
  manifest: featureLineageTrackerManifest,
  apply(ctx) {
    ctx.effect(() => {
      const panelApi = createLineagePanelApi(ctx);
      ctx.provide('lineagePanel', null);
      ctx.set('lineagePanel', panelApi);

      setLineageRecord(ctx, {
        state: {
          active: false,
          selectedIds: [],
          ancestorIds: [],
          descendantIds: [],
          upstreamRelationIds: [],
          downstreamRelationIds: [],
          highlightNodeIds: [],
          nodeRoles: new Map(),
          relationRoles: new Map(),
        },
        revision: 0,
      });

      const disposeOverlay = ctx.ui.registerCanvasOverlay({
        id: `${featureLineageTrackerManifest.id}-overlay`,
        order: 35,
        component: LineageOverlay,
      });

      const disposeBottomPanel = ctx.ui.registerCanvasOverlay({
        id: `${featureLineageTrackerManifest.id}-bottom-panel`,
        order: 38,
        component: BottomLineageOverlay,
      });

      const rebuild = (): void => {
        recomputeLineage(ctx);
      };

      const disposers: Array<() => void> = [
        disposeOverlay,
        disposeBottomPanel,
        ctx.on('canvas:selection-changed', rebuild),
        ctx.on('canvas:relations-changed', rebuild),
        ctx.on('canvas:items-removed', rebuild),
        ctx.on('canvas:items-added', rebuild),
        ctx.on('canvas:items-updated', rebuild),
        ctx.on('workspace:switched', rebuild),
        ctx.canvasState.subscribeNonViewport((next,previous)=>{
          if (next.rootPath===previous.rootPath) return;
          panelApi.setOpen(false);
          panelApi.pinCenter(null);
          for (const id of panelApi.getState().compareIds) panelApi.removeCompare(id);
        }),
      ];

      rebuild();

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        disposeLineagePanelApi(ctx);
        disposeLineageRecord(ctx);
        ctx.emit('lineage:changed', {
          selectedIds: [],
          ancestorIds: [],
          descendantIds: [],
          upstreamRelationIds: [],
          downstreamRelationIds: [],
          nodes: [],
          relations: [],
        });
      };
    });
  },
};

export { featureLineageTrackerManifest } from './manifest';
export {
  collectAncestors,
  collectDescendants,
  computeLineageState,
  emptyLineageState,
  getNodeOpacity,
  getRelationOpacity,
} from './logic/lineage';
export {
  disposeLineageRecord,
  getLineageRevision,
  getLineageState,
  recomputeLineage,
  setLineageRecord,
} from './logic/store';
export {
  LINEAGE_LAYER_META,
  buildBottomLineageSnapshot,
  classifyRelationLayer,
  deriveDirectoryPairs,
  extractParentDirLabel,
} from './logic/bottomLineage';
export type {
  BottomLineageEdge,
  BottomLineageNode,
  BottomLineageSnapshot,
  DirectoryFilePair,
  DirectoryPairGroup,
  LineageSemanticLayer,
} from './logic/bottomLineage';
export {
  createLineagePanelApi,
  disposeLineagePanelApi,
  getLineagePanelApi,
} from './logic/panelStore';
export type { LineagePanelApi, LineagePanelState } from './logic/panelStore';
export { BottomLineageOverlay } from './components/BottomLineageOverlay';
export { BottomLineagePanel } from './components/BottomLineagePanel';
export { LineageOverlay } from './components/LineageOverlay';
export type { LineageStats, LineageNodeRole, LineageState } from './types';
