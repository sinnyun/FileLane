import { NetworkIcon } from '@shared/icons';
import { createElement } from 'react';
import { selectionHighlight } from '@core/services/selectionHighlightPreference';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { BottomLineageOverlay } from './components/BottomLineageOverlay';
import { LineageOverlay } from './components/LineageOverlay';
import { WorkbenchRelationToolbar, WorkbenchRelationWorld, WorkbenchRelationPanel } from './components/WorkbenchRelations';
import { createWorkbenchRelationController } from './logic/workbenchRelationController';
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
  inject: {
    bridge: { required: true },
    canvasState: { required: true },
    ui: { required: true },
    projectIntelligence: { required: false },
    folderWorkbench: { required: false },
  },
  manifest: featureLineageTrackerManifest,
  apply(ctx) {
    ctx.effect(() => {
      const panelApi = createLineagePanelApi(ctx);
      const workbenchRelations=createWorkbenchRelationController(ctx);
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
        ctx.ui.registerToolbarAction({id:'workbench-relations',icon:NetworkIcon,groupIcon:NetworkIcon,label:'跨区关联',order:31,group:'连线与关联',
          render:()=>createElement(WorkbenchRelationToolbar,{controller:workbenchRelations})}),
        ctx.ui.registerCanvasOverlay({id:'workbench-relations-world',space:'world',order:45,
          component:props=>createElement(WorkbenchRelationWorld,{...props,controller:workbenchRelations})}),
        ctx.ui.registerCanvasOverlay({id:'workbench-relations-panel',space:'screen',order:46,
          component:()=>createElement(WorkbenchRelationPanel,{controller:workbenchRelations})}),
        ctx.ui.registerCommand({id:'workbench-relations-cancel',label:'退出或取消跨区关联',
          matches:event=>event.key==='Escape'&&workbenchRelations.getSnapshot().active,execute:workbenchRelations.cancel}),
        selectionHighlight.subscribe(rebuild),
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
        workbenchRelations.dispose();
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

export default featureLineageTrackerPlugin;
