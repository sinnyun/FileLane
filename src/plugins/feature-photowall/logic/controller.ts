import type { Context } from 'cordis';
import type { PhotoWallController, PhotoWallLayoutMode } from '../types';
import { computeGridLayout, computeMasonryLayout } from './layout';

const controllers = new WeakMap<Context, PhotoWallController>();

function resolveControllerKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

export function createPhotoWallController(ctx: Context): PhotoWallController {
  let layoutMode: PhotoWallLayoutMode = 'grid';
  let searchOpen = false;
  let importOpen = false;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const applyLayout = (mode: PhotoWallLayoutMode): void => {
    layoutMode = mode;
    const currentItems = Array.from(ctx.canvasState.getState().items.values());
    if (currentItems.length > 0) {
      const laidOut =
        mode === 'masonry'
          ? computeMasonryLayout(currentItems)
          : computeGridLayout(currentItems);
      ctx.canvasState.enqueueUpserts(laidOut);
      ctx.canvasState.flush();
    }
    notify();
  };

  const controller: PhotoWallController = {
    getLayoutMode: () => layoutMode,
    setLayoutMode: (mode) => {
      if (layoutMode === mode) {
        return;
      }
      layoutMode = mode;
      notify();
    },
    applyLayout,
    isSearchOpen: () => searchOpen,
    setSearchOpen: (open) => {
      if (searchOpen === open) {
        return;
      }
      searchOpen = open;
      if (open) {
        importOpen = false;
      }
      notify();
    },
    toggleSearch: () => {
      controller.setSearchOpen(!searchOpen);
    },
    isImportOpen: () => importOpen,
    setImportOpen: (open) => {
      if (importOpen === open) {
        return;
      }
      importOpen = open;
      if (open) {
        searchOpen = false;
      }
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  controllers.set(resolveControllerKey(ctx), controller);
  return controller;
}

export function getPhotoWallController(ctx: Context): PhotoWallController | undefined {
  return controllers.get(resolveControllerKey(ctx));
}

export function disposePhotoWallController(ctx: Context): void {
  controllers.delete(resolveControllerKey(ctx));
}
