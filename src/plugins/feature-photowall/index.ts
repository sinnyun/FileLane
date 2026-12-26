import { createElement, type ComponentType } from 'react';
import FolderInputIcon from 'kubai-icons-react/line/icons/folder-input';
import GridIcon from 'kubai-icons-react/line/icons/grid';
import LayoutDashboardIcon from 'kubai-icons-react/line/icons/layout-dashboard';
import SearchIcon from 'kubai-icons-react/line/icons/search';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { FolderImportModal } from './components/FolderImportModal';
import { OmniSearchModal } from './components/OmniSearchModal';
import {
  createPhotoWallController,
  disposePhotoWallController,
} from './logic/controller';
import {
  DEFAULT_GRID_COLUMNS,
  archiveEntryToCanvasItem,
  buildRootFolderId,
  createRootFolderContainer,
} from './logic/layout';
import { featurePhotowallManifest } from './manifest';

function renderToolbarButton(
  label: string,
  Icon: ComponentType<{ size?: number }>,
  onClick: () => void,
  title?: string,
) {
  return createElement(
    'button',
    {
      type: 'button',
      className: 'fl-btn',
      title: title ?? label,
      onClick,
    },
    createElement(Icon, { size: 14 }),
    label,
  );
}

export const featurePhotowallPlugin: FrontendPluginDefinition = {
  manifest: featurePhotowallManifest,
  apply(ctx) {
    const controller = createPhotoWallController(ctx);
    const createdRoots = new Set<string>();
    const scanRevisions = new Map<string, number>();

    const normalizePathKey = (raw: string): string =>
      raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

    const findExistingRootFolder = (
      items: ReadonlyMap<string, import('@shared/domain').CanvasItem>,
      rootPath: string,
    ) => {
      const rootId = buildRootFolderId(rootPath);
      const byId = items.get(rootId);
      if (byId) {
        return byId;
      }
      const targetKey = normalizePathKey(rootPath);
      for (const candidate of items.values()) {
        if (
          (candidate.kind === 'folder' || candidate.kind === 'group') &&
          candidate.sourcePath &&
          normalizePathKey(candidate.sourcePath) === targetKey
        ) {
          return candidate;
        }
      }
      return undefined;
    };

    const ensureRootFolderNode = (
      rootPath: string,
      totalIndexed: number,
      bumpRevision: boolean,
    ): { matchedProjectRoot: boolean } => {
      const state = ctx.canvasState.getState();
      const existingRoot = findExistingRootFolder(state.items, rootPath);
      const prevRev = scanRevisions.get(rootPath) ?? 0;
      const nextRev = bumpRevision ? prevRev + 1 : prevRev;
      scanRevisions.set(rootPath, nextRev);

      if (!existingRoot) {
        // If the active workspace already owns this project root (e.g. background
        // thumbnail prewarm in Project Mode after user removed/reorganized nodes),
        // do not spawn an unsolicited duplicate root folder node.
        if (state.rootPath && normalizePathKey(state.rootPath) === normalizePathKey(rootPath) && state.items.size > 0) {
          return { matchedProjectRoot: true };
        }
        const containerIndex = createdRoots.size;
        const rootContainer = createRootFolderContainer(rootPath, containerIndex);
        rootContainer.metadata = {
          ...rootContainer.metadata,
          indexedCount: totalIndexed,
          scanRevision: nextRev,
        };
        if (state.items.size > 0) {
          let maxY = 0;
          for (const existing of state.items.values()) {
            if (existing.parentGroupId !== null) {
              continue;
            }
            const bottom = existing.position.y + existing.size.height;
            if (bottom > maxY) {
              maxY = bottom;
            }
          }
          if (maxY > 0) {
            rootContainer.position.y = Math.round(maxY + 72);
          }
        }
        createdRoots.add(rootPath);
        ctx.canvasState.enqueueUpserts([rootContainer]);
        return { matchedProjectRoot: false };
      }

      const prevCount =
        typeof existingRoot.metadata.indexedCount === 'number'
          ? existingRoot.metadata.indexedCount
          : -1;
      const prevStoredRev =
        typeof existingRoot.metadata.scanRevision === 'number'
          ? existingRoot.metadata.scanRevision
          : -1;
      if (prevCount !== totalIndexed || prevStoredRev !== nextRev) {
        ctx.canvasState.enqueueTransientPatches([
          {
            id: existingRoot.id,
            metadata: {
              ...existingRoot.metadata,
              lazyDirectory: true,
              indexedCount: totalIndexed,
              scanRevision: nextRev,
            },
          },
        ]);
      }
      return { matchedProjectRoot: existingRoot.metadata.isProjectRoot === true };
    };

    ctx.effect(() => {
      const disposers: Array<() => void> = [
        ctx.ui.registerToolbarAction({
          id: 'photowall-import',
          label: '导入文件夹',
          order: 10,
          render: () =>
            renderToolbarButton(
              '导入目录',
              FolderInputIcon,
              () => {
                controller.setImportOpen(true);
              },
              '扫描并导入本地目录（桌面端）',
            ),
        }),
        ctx.ui.registerToolbarAction({
          id: 'photowall-search',
          label: '搜索 (Alt+Space)',
          order: 20,
          render: () =>
            renderToolbarButton(
              '搜索',
              SearchIcon,
              () => {
                controller.toggleSearch();
              },
              '全局搜索 (Alt+Space / Ctrl+K)',
            ),
        }),
        ctx.ui.registerToolbarAction({
          id: 'photowall-layout-grid',
          label: '网格布局',
          order: 30,
          render: () =>
            renderToolbarButton(
              '网格',
              GridIcon,
              () => {
                controller.applyLayout('grid');
                ctx.ui.pushToast('已应用网格布局', 'info', 1500);
              },
              '应用网格布局',
            ),
        }),
        ctx.ui.registerToolbarAction({
          id: 'photowall-layout-masonry',
          label: '瀑布流布局',
          order: 40,
          render: () =>
            renderToolbarButton(
              '瀑布流',
              LayoutDashboardIcon,
              () => {
                controller.applyLayout('masonry');
                ctx.ui.pushToast('已应用瀑布流布局', 'info', 1500);
              },
              '应用瀑布流布局',
            ),
        }),
        ctx.ui.registerOmniModal({
          id: 'photowall-omni-search',
          order: 10,
          component: OmniSearchModal,
        }),
        ctx.ui.registerOmniModal({
          id: 'photowall-folder-import',
          order: 20,
          component: FolderImportModal,
        }),
      ];

      disposers.push(
        ctx.on('fs:chunk-ready', (payload) => {
          // Stage 2 shallow-lazy architecture: keep only the root folder node on
          // the canvas; nested entries stay in the backend/web index and are
          // fetched level-by-level via `fs:list-children`.
          ensureRootFolderNode(payload.rootPath, payload.totalIndexed, false);
          ctx.canvasState.setIndexedTotalCount(payload.totalIndexed);
        }),
      );

      disposers.push(
        ctx.on('fs:scan-complete', (payload) => {
          const { matchedProjectRoot } = ensureRootFolderNode(
            payload.rootPath,
            payload.totalIndexed,
            true,
          );
          ctx.canvasState.flush();
          ctx.canvasState.setIndexedTotalCount(payload.totalIndexed);
          ctx.canvasState.setScanState(null, false);
          if (!payload.cancelled && payload.totalIndexed > 0 && !matchedProjectRoot) {
            const name = payload.rootPath.split(/[\\/]/).filter(Boolean).pop() || payload.rootPath;
            ctx.ui.pushToast(
              `已挂载目录「${name}」（共索引 ${payload.totalIndexed} 项，按层懒加载）`,
              'success',
              2800,
            );
          }
        }),
      );

      disposers.push(
        ctx.on('intent:expand-archive', ({ itemId, archivePath }) => {
          void ctx.bridge
            .invoke('archive:list-entries', { archivePath, imagesOnly: true })
            .then((response) => {
              if (response.entries.length === 0) {
                return;
              }
              const sourceItem = ctx.canvasState.getState().items.get(itemId);
              const origin = sourceItem
                ? {
                    x: sourceItem.position.x + sourceItem.size.width + 48,
                    y: sourceItem.position.y,
                  }
                : { x: 0, y: 0 };

              const expandedItems = response.entries.map((entry, index) =>
                archiveEntryToCanvasItem(
                  entry,
                  response.archivePath,
                  index,
                  DEFAULT_GRID_COLUMNS,
                  origin,
                ),
              );
              ctx.canvasState.enqueueUpserts(expandedItems);
            });
        }),
      );

      const handleKeyDown = (event: KeyboardEvent): void => {
        const isAltSpace = event.altKey && event.code === 'Space';
        const isCtrlK = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
        if (isAltSpace || isCtrlK) {
          event.preventDefault();
          controller.toggleSearch();
        }
      };

      if (typeof window !== 'undefined') {
        window.addEventListener('keydown', handleKeyDown);
        disposers.push(() => {
          window.removeEventListener('keydown', handleKeyDown);
        });
      }

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        disposePhotoWallController(ctx);
      };
    });
  },
};
