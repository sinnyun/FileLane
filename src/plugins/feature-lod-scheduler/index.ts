import { createElement, useSyncExternalStore } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import type { CanvasItem, LODLevel, ThumbTaskDescriptor, Viewport } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { LodStatusBadge } from './components/LodStatusBadge';
import { DEFAULT_LOD_LRU_MAX, LodLruPool } from './logic/lod-lru';
import { SpatialRTree } from './logic/spatial-rtree';
import { featureLodSchedulerManifest } from './manifest';
import type { LodSchedulerConfig, LodSchedulerStats } from './types';

export const DEFAULT_LOD_SCHEDULER_CONFIG: LodSchedulerConfig = {
  maxCacheEntries: DEFAULT_LOD_LRU_MAX,
  viewportThrottleMs: 50,
};

export function computeTargetLod(zoom: number): LODLevel {
  if (zoom < 0.35) {
    return 'lod0';
  }
  if (zoom < 0.9) {
    return 'lod1';
  }
  if (zoom < 2.0) {
    return 'lod2';
  }
  return 'original';
}

function getMtimeMs(item: CanvasItem): number {
  const raw = item.metadata.mtimeMs;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

export const featureLodSchedulerPlugin: FrontendPluginDefinition = {
  manifest: featureLodSchedulerManifest,
  apply(ctx) {
    const config = DEFAULT_LOD_SCHEDULER_CONFIG;
    const rtree = new SpatialRTree();
    let viewportGeneration = 0;
    let disposed = false;

    let stats: LodSchedulerStats = {
      cacheSize: 0,
      maxCacheEntries: config.maxCacheEntries,
      generation: 0,
      indexedCount: 0,
      lastVisibleCount: 0,
      lastTargetLod: 'lod1',
    };

    const listeners = new Set<() => void>();
    const emitStats = (): void => {
      for (const listener of listeners) {
        listener();
      }
    };

    const lruPool = new LodLruPool(config.maxCacheEntries, (id) => {
      if (disposed) {
        return;
      }
      ctx.canvasState.enqueuePatches([{ id, loadedLod: 'lod0' }]);
    });

    const updateStats = (patch: Partial<LodSchedulerStats>): void => {
      stats = {
        ...stats,
        ...patch,
        cacheSize: lruPool.size(),
        indexedCount: rtree.size(),
      };
      emitStats();
    };

    rtree.syncFromItems(ctx.canvasState.getState().items);
    updateStats({});

    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingViewport: Viewport | null = null;
    let lastRunMs = 0;

    const processViewport = (viewport: Viewport): void => {
      if (disposed) {
        return;
      }
      const visibleIds = rtree.queryBounds(viewport.bounds);
      const targetLod = computeTargetLod(viewport.zoom);
      const itemsMap = ctx.canvasState.getState().items;
      const tasks: ThumbTaskDescriptor[] = [];

      for (const id of visibleIds) {
        const item = itemsMap.get(id);
        if (!item) {
          continue;
        }
        if (item.kind !== 'image') {
          continue;
        }
        if (!item.sourcePath && !item.archiveSource) {
          continue;
        }
        tasks.push({
          id: item.id,
          sourcePath: item.sourcePath,
          archiveSource: item.archiveSource,
          mtimeMs: getMtimeMs(item),
          targetLod,
        });
      }

      viewportGeneration += 1;
      const generation = viewportGeneration;

      updateStats({
        generation,
        lastVisibleCount: visibleIds.length,
        lastTargetLod: targetLod,
      });

      void ctx.bridge.invoke(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, {
        generation,
        items: tasks,
      });
    };

    const scheduleViewport = (viewport: Viewport): void => {
      const now = Date.now();
      const elapsed = now - lastRunMs;

      if (elapsed >= config.viewportThrottleMs && throttleTimer === null) {
        lastRunMs = now;
        pendingViewport = null;
        processViewport(viewport);
        return;
      }

      pendingViewport = viewport;
      if (throttleTimer !== null) {
        return;
      }

      const delay = Math.max(0, config.viewportThrottleMs - elapsed);
      throttleTimer = setTimeout(() => {
        throttleTimer = null;
        if (pendingViewport) {
          const next = pendingViewport;
          pendingViewport = null;
          lastRunMs = Date.now();
          processViewport(next);
        }
      }, delay);
    };

    function LodOverlay() {
      const currentStats = useSyncExternalStore(
        (onChange) => {
          listeners.add(onChange);
          return () => {
            listeners.delete(onChange);
          };
        },
        () => stats,
        () => stats,
      );
      return createElement(LodStatusBadge, { stats: currentStats });
    }

    ctx.effect(() => {
      const disposers = [
        ctx.on('canvas:items-added', ({ items }) => {
          for (const item of items) {
            rtree.upsert(item);
          }
          updateStats({});
        }),
        ctx.on('canvas:items-updated', ({ items }) => {
          for (const item of items) {
            rtree.upsert(item);
          }
          updateStats({});
        }),
        ctx.on('canvas:items-removed', ({ ids }) => {
          for (const id of ids) {
            rtree.remove(id);
            lruPool.remove(id);
          }
          updateStats({});
        }),
        ctx.on('viewport:changed', ({ viewport }) => {
          scheduleViewport(viewport);
        }),
        ctx.on('thumb:batch-ready', ({ items }) => {
          if (items.length === 0) {
            return;
          }
          const patches: Array<{ id: string } & Partial<CanvasItem>> = [];
          for (const ready of items) {
            const url = ready.cachePath
              ? ctx.bridge.toAssetUrl(ready.cachePath)
              : (ready.assetUrl ?? '');
            if (ready.lodLevel !== 'lod0' && url) {
              lruPool.record(ready.id, ready.lodLevel, url);
            }
            patches.push({
              id: ready.id,
              displayUrl: url || null,
              loadedLod: ready.lodLevel,
            });
          }
          ctx.canvasState.enqueuePatches(patches);
          updateStats({});
        }),
        ctx.ui.registerCanvasOverlay({
          id: `${featureLodSchedulerManifest.id}-overlay`,
          order: 90,
          component: LodOverlay,
        }),
      ];

      return () => {
        disposed = true;
        if (throttleTimer !== null) {
          clearTimeout(throttleTimer);
          throttleTimer = null;
        }
        pendingViewport = null;
        for (const dispose of disposers) {
          dispose();
        }
        rtree.clear();
        lruPool.clear();
        listeners.clear();
      };
    });
  },
};

export { featureLodSchedulerManifest } from './manifest';
export { DEFAULT_LOD_LRU_MAX, LodLruPool } from './logic/lod-lru';
export { SpatialRTree } from './logic/spatial-rtree';
export { LodStatusBadge } from './components/LodStatusBadge';
export type {
  LodCacheEntry,
  LodEvictHandler,
  LodSchedulerConfig,
  LodSchedulerStats,
  SpatialEntry,
} from './types';
