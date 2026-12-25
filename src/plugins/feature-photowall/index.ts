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
  entryToCanvasItem,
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
    const rootIndexByPath = new Map<string, number>();
    const rootOrigins = new Map<string, { x: number; y: number }>();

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
          const rootId = buildRootFolderId(payload.rootPath);
          const upserts = [];
          let origin = rootOrigins.get(payload.rootPath);
          const existingRoot = ctx.canvasState.getState().items.get(rootId);

          if (!existingRoot && !origin) {
            const containerIndex = rootOrigins.size;
            const rootContainer = createRootFolderContainer(payload.rootPath, containerIndex);
            // Place below any existing canvas items so imported directories do not overlap them.
            const existingItems = ctx.canvasState.getState().items;
            if (existingItems.size > 0) {
              let maxY = 0;
              for (const existing of existingItems.values()) {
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
            origin = {
              x: rootContainer.position.x + 24,
              y: rootContainer.position.y + rootContainer.size.height + 24,
            };
            rootOrigins.set(payload.rootPath, origin);
            rootIndexByPath.set(payload.rootPath, 0);
            upserts.push(rootContainer);
          } else if (!origin) {
            const base = existingRoot ?? createRootFolderContainer(payload.rootPath, 0);
            origin = {
              x: base.position.x + 24,
              y: base.position.y + base.size.height + 24,
            };
            rootOrigins.set(payload.rootPath, origin);
          }

          const startIdx = rootIndexByPath.get(payload.rootPath) ?? 0;
          const items = payload.entries.map((entry, idx) =>
            entryToCanvasItem(
              entry,
              startIdx + idx,
              DEFAULT_GRID_COLUMNS,
              null,
              rootId,
              origin,
            ),
          );
          rootIndexByPath.set(payload.rootPath, startIdx + items.length);
          upserts.push(...items);

          if (upserts.length > 0) {
            ctx.canvasState.enqueueUpserts(upserts);
          }
          ctx.canvasState.setIndexedTotalCount(payload.totalIndexed);
        }),
      );

      disposers.push(
        ctx.on('fs:scan-complete', (payload) => {
          ctx.canvasState.setIndexedTotalCount(payload.totalIndexed);
          ctx.canvasState.setScanState(null, false);
          if (!payload.cancelled && payload.emittedCount > 0) {
            const name = payload.rootPath.split(/[\\/]/).filter(Boolean).pop() || payload.rootPath;
            ctx.ui.pushToast(
              `已扫描「${name}」（${payload.emittedCount} 项），已收纳入折叠的根文件夹容器`,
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
