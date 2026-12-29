import { LayersIcon, MinimizeIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import type { CanvasItem } from '@shared/domain';
import { FolderContainerOverlay } from './components/FolderContainerOverlay';
import {
  DEFAULT_COLLISION_GAP,
  computeCollisionAvoidancePatches,
  getDirectorySizeForCount,
} from './logic/directorySize';
import {
  createFolderContainerApi,
  disposeFolderContainerApi,
  notifyFolderContainerSync,
} from './logic/service';
import { featureFolderContainerManifest } from './manifest';
export const featureFolderContainerPlugin: FrontendPluginDefinition = {
  inject: ['canvasState', 'ui'],
  manifest: featureFolderContainerManifest,
  apply(ctx) {
    ctx.effect(() => {
      const api = createFolderContainerApi(ctx);
      ctx.set('folderContainer', api);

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
          label: '折叠 / 展开分组', icon: LayersIcon,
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
          id: 'folder-fit-content',
          label: '适应内容大小', icon: MinimizeIcon,
          hint: 'Auto',
          order: 26,
          group: 'container',
          when: ({ items }) => items.some((item) => item.kind === 'folder' || item.kind === 'group'),
          isDisabled: ({ items }) => {
            const containers = items.filter((item) => item.kind === 'folder' || item.kind === 'group');
            return containers.length > 0 && containers.every((item) => item.metadata.locked === true);
          },
          onSelect: (targetIds) => {
            const stateSnap = ctx.canvasState.getState();
            const patches: Array<{ id: string } & Partial<CanvasItem>> = [];
            const patchedIds = new Set<string>();
            let fittedCount = 0;

            for (const id of targetIds) {
              const folder = stateSnap.items.get(id);
              if (!folder || (folder.kind !== 'folder' && folder.kind !== 'group')) {
                continue;
              }
              if (folder.metadata.locked === true) {
                continue;
              }
              let directCount = 0;
              for (const candidate of stateSnap.items.values()) {
                if (candidate.parentGroupId === folder.id) {
                  directCount += 1;
                }
              }
              if (directCount === 0 && typeof folder.metadata.indexedCount === 'number') {
                directCount = folder.metadata.indexedCount;
              }
              const targetSize = getDirectorySizeForCount(directCount);
              const nextMeta = { ...folder.metadata, sizePolicy: 'auto' as const };
              patches.push({ id: folder.id, size: targetSize, metadata: nextMeta });
              patchedIds.add(folder.id);
              const avoidance = computeCollisionAvoidancePatches(
                stateSnap.items,
                folder.id,
                folder.position,
                targetSize,
                DEFAULT_COLLISION_GAP,
              );
              for (const p of avoidance) {
                if (!patchedIds.has(p.id) && ctx.canvasState.sharesLayoutGroup(folder, stateSnap.items.get(p.id)!)) {
                  patches.push(p);
                  patchedIds.add(p.id);
                }
              }
              fittedCount += 1;
            }

            if (patches.length === 0) {
              ctx.ui.pushToast('请选择未锁定的文件夹卡片后再适应内容大小', 'info', 1800);
              return;
            }
            ctx.canvasState.commitGraph({ patches });
            ctx.ui.pushToast(`已将 ${fittedCount} 个文件夹恢复为自动分档尺寸`, 'success', 1800);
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
} from './logic/containers';
export {
  createFolderContainerApi,
  disposeFolderContainerApi,
  getFolderContainerApi,
  getFolderContainerRevision,
  subscribeFolderContainer,
} from './logic/service';
export {
  AUTO_FIT_GRID_METRICS,
  DEFAULT_COLLISION_GAP,
  DIRECTORY_EMPTY_HEIGHT,
  DIRECTORY_EMPTY_WIDTH,
  DIRECTORY_MAX_HEIGHT,
  DIRECTORY_MAX_VISIBLE_COLUMNS,
  DIRECTORY_MAX_VISIBLE_ITEMS,
  DIRECTORY_MAX_VISIBLE_ROWS,
  DIRECTORY_MAX_WIDTH,
  DIRECTORY_MIN_HEIGHT,
  DIRECTORY_MIN_WIDTH,
  clampDirectorySize,
  computeCollisionAvoidancePatches,
  computeDirectoryScrollInfo,
  getDirectorySizeForCount,
  getDirectoryTier,
  isDirectoryAutoSized,
  planAutoSizeAction,
  readDirectorySizePolicy,
} from './logic/directorySize';
export type {
  AutoSizeAction,
  DirectoryScrollInfo,
  DirectorySizePolicy,
  DirectorySizeTier,
} from './logic/directorySize';
export { FolderContainerOverlay } from './components/FolderContainerOverlay';
export type {
  CanvasItem,
  CanvasRelation,
  CollapsedContainerInfo,
  FolderContainerApi,
  FolderContainerChangePayload,
  ProxiedRelation,
  RectBounds,
} from './types';

export default featureFolderContainerPlugin;
