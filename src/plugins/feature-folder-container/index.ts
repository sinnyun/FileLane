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

      const clearSwimlanes = (): void => {
        const state = ctx.canvasState.getState();
        const laneIds: string[] = [];
        const laneIdSet = new Set<string>();
        for (const item of state.items.values()) {
          if (
            item.kind === 'group' &&
            (item.metadata.swimlane === true || item.id.startsWith(SWIMLANE_GROUP_PREFIX))
          ) {
            laneIds.push(item.id);
            laneIdSet.add(item.id);
          }
        }
        if (laneIds.length === 0) {
          return;
        }
        const patches: Array<{ id: string; parentGroupId: null }> = [];
        for (const item of state.items.values()) {
          if (item.parentGroupId && laneIdSet.has(item.parentGroupId)) {
            patches.push({ id: item.id, parentGroupId: null });
          }
        }
        ctx.canvasState.commitGraph({
          ...(patches.length > 0 ? { patches } : {}),
          deletes: laneIds,
        });
      };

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
          if (payload.clear) {
            clearSwimlanes();
            return;
          }
          applySwimlanes({
            orientation: payload.orientation,
            laneKey: payload.laneKey,
            laneOrder: payload.laneOrder,
            includeEmptyLanes: payload.includeEmptyLanes,
            includeFolders: payload.includeFolders,
            ...(payload.includeEmptyLanes
              ? { minLaneWidth: 252, minLaneHeight: 540, laneGap: 24 }
              : {}),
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
          label: '折叠 / 展开分组',
          order: 25,
          hint: '子流程',
          group: 'container',
          when: ({ items }) => items.some((item) => item.kind === 'group'),
          resolveLabel: ({ items }) => {
            const groups = items.filter((item) => item.kind === 'group');
            const allCollapsed = groups.length > 0 && groups.every((g) => api.isCollapsed(g.id));
            if (groups.length === 1) {
              return allCollapsed ? '展开分组' : '折叠分组';
            }
            return allCollapsed ? '展开所选分组' : '折叠所选分组';
          },
          onSelect: (targetIds) => {
            const items = ctx.canvasState.getState().items;
            for (const id of targetIds) {
              if (items.get(id)?.kind === 'group') {
                api.toggle(id);
              }
            }
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'folder-container-apply-swimlanes',
          label: '按轨道排列',
          order: 26,
          hint: '阶段',
          group: 'container',
          when: ({ targetIds }) => targetIds.length === 0,
          onSelect: () => {
            applySwimlanes({
              orientation: 'vertical',
              includeEmptyLanes: true,
              includeFolders: true,
              minLaneWidth: 252,
              minLaneHeight: 540,
              laneGap: 24,
              laneOrder: [
                '00 默认空白',
                '01 设计主题',
                '02 延展设计',
                '03 制作文件',
                '04 下单文件',
                '05 归档打包',
              ],
            });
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
