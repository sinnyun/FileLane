import type { FrontendPluginDefinition } from '@core/kernel/types';
import { LineageOverlay } from './components/LineageOverlay';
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

      const rebuild = (): void => {
        recomputeLineage(ctx);
      };

      const disposers: Array<() => void> = [
        disposeOverlay,
        ctx.on('canvas:selection-changed', rebuild),
        ctx.on('canvas:relations-changed', rebuild),
        ctx.on('canvas:items-removed', rebuild),
        ctx.on('canvas:items-added', rebuild),
        ctx.on('canvas:items-updated', rebuild),
        ctx.on('workspace:switched', rebuild),
      ];

      rebuild();

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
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
export { LineageOverlay } from './components/LineageOverlay';
export type { LineageStats, LineageNodeRole, LineageState } from './types';
