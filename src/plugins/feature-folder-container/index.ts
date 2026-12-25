import type { FrontendPluginDefinition } from '@core/kernel/types';
import { FolderContainerOverlay } from './components/FolderContainerOverlay';
import {
  createFolderContainerApi,
  disposeFolderContainerApi,
  notifyFolderContainerSync,
} from './logic/service';
import {
  computeSwimlaneLayout,
  SWIMLANE_GROUP_PREFIX,
} from './logic/swimlane';
import { featureFolderContainerManifest } from './manifest';
import type { SwimlaneOptions } from './types';

export interface ApplySwimlanesHandlerOptions extends SwimlaneOptions {
  /** Origin override for the first lane. */
  originX?: number;
  originY?: number;
}

export const featureFolderContainerPlugin: FrontendPluginDefinition = {
  manifest: featureFolderContainerManifest,
  apply(ctx) {
    ctx.effect(() => {
      const api = createFolderContainerApi(ctx);
      ctx.provide('folderContainer', null);
      ctx.set('folderContainer', api);

      const applySwimlanes = (options: ApplySwimlanesHandlerOptions = {}): void => {
        const state = ctx.canvasState.getState();
        const result = computeSwimlaneLayout(state.items, {
          ...options,
          origin:
            options.origin ??
            (options.originX !== undefined || options.originY !== undefined
              ? { x: options.originX ?? 0, y: options.originY ?? 0 }
              : undefined),
        });
        if (result.lanes.length === 0 && result.members.length === 0) {
          return;
        }
        // Swimlane containers created earlier but no longer used are removed
        // (e.g. switching orientation or removing all staged items).
        const nextLaneIds = new Set(result.lanes.map((lane) => lane.id));
        const staleLaneIds = Array.from(state.items.values())
          .filter(
            (item) =>
              item.kind === 'group' &&
              typeof item.id === 'string' &&
              item.id.startsWith(SWIMLANE_GROUP_PREFIX) &&
              !nextLaneIds.has(item.id),
          )
          .map((item) => item.id);
        ctx.canvasState.commitGraph({
          upserts: [...result.lanes, ...result.members],
          deletes: staleLaneIds,
        });
      };

      const disposers: Array<() => void> = [
        ctx.ui.registerCanvasOverlay({
          id: `${featureFolderContainerManifest.id}-overlay`,
          order: 36,
          component: FolderContainerOverlay,
        }),
        ctx.on('intent:toggle-folder-collapse', ({ itemId }) => {
          api.toggle(itemId);
        }),
        ctx.on('intent:set-folder-collapse', ({ itemId, collapsed }) => {
          api.setCollapsed(itemId, collapsed);
        }),
        ctx.on('intent:apply-swimlanes', (payload) => {
          applySwimlanes({
            orientation: payload.orientation,
            laneKey: payload.laneKey,
            laneOrder: payload.laneOrder,
          });
        }),
        ctx.on('canvas:items-added', () => {
          notifyFolderContainerSync(ctx);
        }),
        ctx.on('canvas:items-updated', () => {
          notifyFolderContainerSync(ctx);
        }),
        ctx.on('canvas:items-removed', () => {
          notifyFolderContainerSync(ctx);
        }),
        ctx.ui.registerContextMenuItem({
          id: 'folder-container-toggle-collapse',
          label: 'Collapse / Expand Folder',
          order: 25,
          hint: 'Sub-flow',
          onSelect: (targetIds) => {
            for (const id of targetIds) {
              api.toggle(id);
            }
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'folder-container-apply-swimlanes',
          label: 'Arrange as Swimlanes',
          order: 26,
          hint: 'Stage',
          onSelect: () => {
            applySwimlanes({ orientation: 'horizontal' });
          },
        }),
      ];

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        disposeFolderContainerApi(ctx);
      };
    });
  },
};

export { featureFolderContainerManifest } from './manifest';
export {
  collectDescendantIds,
  computeCollapsedInfo,
  computeHiddenIds,
  computeProxiedRelations,
  computeUnionBounds,
  findCollapsedAncestor,
  getCollapsedIds,
  isCollapsedContainer,
  isContainerKind,
  isSwimlaneItem,
} from './logic/containers';
export {
  createFolderContainerApi,
  disposeFolderContainerApi,
  getFolderContainerApi,
  getFolderContainerRevision,
  subscribeFolderContainer,
} from './logic/service';
export {
  computeSwimlaneLayout,
  DEFAULT_SWIMLANE_LANE_KEY,
  DEFAULT_SWIMLANE_TITLE,
  resolveLaneKey,
  SWIMLANE_GROUP_PREFIX,
} from './logic/swimlane';
export { FolderContainerOverlay } from './components/FolderContainerOverlay';
export type {
  CanvasItem,
  CanvasRelation,
  CollapsedContainerInfo,
  FolderContainerApi,
  FolderContainerChangePayload,
  ProxiedRelation,
  RectBounds,
  SwimlaneOptions,
  SwimlaneResult,
} from './types';
