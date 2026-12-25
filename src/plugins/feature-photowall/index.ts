import { createElement } from 'react';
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
  entryToCanvasItem,
} from './logic/layout';
import { featurePhotowallManifest } from './manifest';

function renderToolbarButton(label: string, onClick: () => void) {
  return createElement(
    'button',
    {
      type: 'button',
      onClick,
      style: {
        padding: '4px 10px',
        borderRadius: 6,
        border: '1px solid rgba(148, 163, 184, 0.3)',
        backgroundColor: 'rgba(30, 41, 59, 0.85)',
        color: '#e2e8f0',
        fontSize: 12,
        cursor: 'pointer',
      },
    },
    label,
  );
}

export const featurePhotowallPlugin: FrontendPluginDefinition = {
  manifest: featurePhotowallManifest,
  apply(ctx) {
    const controller = createPhotoWallController(ctx);
    let nextStreamIndex = ctx.canvasState.getState().items.size;

    ctx.effect(() => {
      const disposers: Array<() => void> = [
        ctx.ui.registerToolbarAction({
          id: 'photowall-import',
          label: 'Import Folder',
          order: 10,
          render: () =>
            renderToolbarButton('Import Folder', () => {
              controller.setImportOpen(true);
            }),
        }),
        ctx.ui.registerToolbarAction({
          id: 'photowall-search',
          label: 'Search (Alt+Space)',
          order: 20,
          render: () =>
            renderToolbarButton('Search (Alt+Space)', () => {
              controller.toggleSearch();
            }),
        }),
        ctx.ui.registerToolbarAction({
          id: 'photowall-layout-grid',
          label: 'Grid Layout',
          order: 30,
          render: () =>
            renderToolbarButton('Grid Layout', () => {
              controller.applyLayout('grid');
            }),
        }),
        ctx.ui.registerToolbarAction({
          id: 'photowall-layout-masonry',
          label: 'Masonry Layout',
          order: 40,
          render: () =>
            renderToolbarButton('Masonry Layout', () => {
              controller.applyLayout('masonry');
            }),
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
          const items = payload.entries.map((entry, idx) =>
            entryToCanvasItem(entry, nextStreamIndex + idx, DEFAULT_GRID_COLUMNS),
          );
          nextStreamIndex += items.length;
          if (items.length > 0) {
            ctx.canvasState.enqueueUpserts(items);
          }
          ctx.canvasState.setIndexedTotalCount(payload.totalIndexed);
        }),
      );

      disposers.push(
        ctx.on('fs:scan-complete', (payload) => {
          ctx.canvasState.setIndexedTotalCount(payload.totalIndexed);
          ctx.canvasState.setScanState(null, false);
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
