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

const REQUEST_TIMEOUT_MS = 60_000;
const LEVELS = ['lod1', 'lod2', 'original'] as const;
type ImageLod = (typeof LEVELS)[number];
const variantKey = (id: string, lod: LODLevel) => `${lod}:${id}`;

// Different up/down thresholds keep small wheel movements from flipping tiers.
// The desktop generator caps "original" at 2048px.
export function computeTargetLod(pixels: number, previous?: LODLevel): ImageLod {
  if (pixels >= 1280 || (previous === 'original' && pixels > 960)) return 'original';
  if (pixels >= 384 || ((previous === 'lod2' || previous === 'original') && pixels > 288))
    return 'lod2';
  return 'lod1';
}

function sourceKey(item: CanvasItem): string {
  return JSON.stringify([item.sourcePath, item.archiveSource, getMtimeMs(item), item.metadata.size]);
}

function insideFolder(item: CanvasItem, items: ReadonlyMap<string, CanvasItem>): boolean {
  if (!item.parentGroupId) return false;
  const seen = new Set<string>();
  let parent: string | null = item.parentGroupId;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const container = items.get(parent);
    if (container?.kind === 'folder') return true;
    parent = container?.parentGroupId ?? null;
  }
  return false;
}

function getMtimeMs(item: CanvasItem): number {
  const raw = item.metadata.mtimeMs;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

interface FolderContainerHiddenProvider {
  getHiddenIds?: () => ReadonlySet<string>;
}

function getHiddenItemIds(ctx: { get?: (name: string) => unknown }): ReadonlySet<string> | null {
  try {
    const service = ctx.get?.('folderContainer') as FolderContainerHiddenProvider | undefined;
    if (service && typeof service.getHiddenIds === 'function') {
      return service.getHiddenIds();
    }
  } catch {
    // ignore optional service absence
  }
  return null;
}

function isNonRasterImage(item: CanvasItem): boolean {
  if (item.mimeType === 'image/svg+xml') {
    return true;
  }
  return typeof item.sourcePath === 'string' && item.sourcePath.toLowerCase().endsWith('.svg');
}

export const featureLodSchedulerPlugin: FrontendPluginDefinition = {
  inject: {
    bridge: { required: true },
    canvasState: { required: true },
    ui: { required: true },
    folderContainer: { required: false },
  },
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

    // Each variant has its own LRU entry. Eviction drops a URL reference,
    // never the currently displayed image or a different tier of that node.
    const lruPool = new LodLruPool(config.maxCacheEntries);

    const remember = (id: string, lod: LODLevel, url: string) => {
      // Blob URLs belong to the web bridge, which can revoke them on eviction.
      if (!url.startsWith('blob:')) lruPool.record(variantKey(id, lod), lod, url);
    };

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
    let latestViewport: Viewport | undefined;
    let targets = new Map<string, ImageLod>();
    const pending = new Map<string, number>();
    const sources = new Map<string, string>();
    const staleUrls = new Set<string>();
    const knownPaths = new Map<string, Set<string>>();
    const pathById = new Map<string, string>();
    const normalizePath = (p: string) => p.replace(/\\/g, '/').toLowerCase();
    const setKnownPath = (id: string, path?: string | null) => {
      const norm = path ? normalizePath(path) : '';
      const old = pathById.get(id);
      if (norm === old) return;
      if (old) {
        const aliases = knownPaths.get(old);
        aliases?.delete(id);
        if (!aliases?.size) knownPaths.delete(old);
        pathById.delete(id);
      }
      if (norm) {
        let aliases = knownPaths.get(norm);
        if (!aliases) knownPaths.set(norm, aliases = new Set());
        aliases.add(id);
        pathById.set(id, norm);
      }
    };
    let staleGenRetries = 0;

    const forget = (id: string) => {
      for (const lod of LEVELS) {
        const key = variantKey(id, lod);
        pending.delete(key);
        lruPool.remove(key);
      }
      targets.delete(id);
      sources.delete(id);
      staleUrls.delete(id);
    };

    const processViewport = (viewport: Viewport): void => {
      if (disposed) {
        return;
      }
      const visibleIds = rtree.queryBounds(viewport.bounds);
      const now = Date.now();
      for (const [id, started] of pending) {
        if (now - started >= REQUEST_TIMEOUT_MS) pending.delete(id);
      }
      const itemsMap = ctx.canvasState.getState().items;
      const hiddenIds = getHiddenItemIds(ctx as unknown as { get?: (name: string) => unknown });
      const tasks: ThumbTaskDescriptor[] = [];
      let hasPendingVisible = false;
      const nextTargets = new Map<string, ImageLod>();
      const patches: Array<Pick<CanvasItem, 'id' | 'displayUrl' | 'loadedLod'>> = [];
      let highest: ImageLod = 'lod1';
      const pixelRatio = globalThis.devicePixelRatio || 1;

      for (const id of visibleIds) {
        if (hiddenIds?.has(id)) {
          continue;
        }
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
        if (isNonRasterImage(item)) {
          continue;
        }
        const source = sourceKey(item);
        const changed = sources.has(id) && sources.get(id) !== source;
        if (changed) {
          forget(id);
          // Keep the previous thumbnail rendered while the updated one decodes
          // so modified nodes refresh smoothly without flashing blank.
          staleUrls.add(id);
        }
        sources.set(id, source);
        setKnownPath(id, item.sourcePath);
        const pixels = Math.max(item.size.width, item.size.height) * viewport.zoom * pixelRatio;
        const targetLod = insideFolder(item, itemsMap)
          ? 'lod1'
          : computeTargetLod(pixels, targets.get(id) ?? item.loadedLod);
        nextTargets.set(id, targetLod);
        if (LEVELS.indexOf(targetLod) > LEVELS.indexOf(highest)) highest = targetLod;
        const key = variantKey(id, targetLod);
        if (!changed && !staleUrls.has(id) && item.displayUrl && item.loadedLod !== 'lod0') {
          if (item.loadedLod === targetLod) continue;
          remember(id, item.loadedLod, item.displayUrl);
        }
        const cached = lruPool.get(key);
        if (cached) {
          patches.push({ id, displayUrl: cached.url, loadedLod: targetLod });
          continue;
        }
        if (pending.has(key)) {
          hasPendingVisible = true;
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

      targets = nextTargets;
      if (patches.length) ctx.canvasState.enqueueTransientPatches(patches);
      if (!tasks.length) {
        if (
          visibleIds.length !== stats.lastVisibleCount ||
          highest !== stats.lastTargetLod ||
          patches.length
        ) {
          updateStats({ lastVisibleCount: visibleIds.length, lastTargetLod: highest });
        }
        return;
      }
      // Keep outstanding nodes alive. Advancing the generation cancels
      // all previous viewport jobs, even those still visible.
      if (!hasPendingVisible) {
        pending.clear();
        viewportGeneration += 1;
      }
      const generation = viewportGeneration;
      for (const task of tasks) pending.set(variantKey(task.id, task.targetLod), now);
      updateStats({ generation, lastVisibleCount: visibleIds.length, lastTargetLod: highest });

      void ctx.bridge
        .invoke(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, {
          generation,
          items: tasks,
        })
        .then((res) => {
          if (disposed) {
            return;
          }
          if (res.accepted > 0) {
            staleGenRetries = 0;
            return;
          }
          for (const task of tasks) {
            const key = variantKey(task.id, task.targetLod);
            if (pending.get(key) === now) pending.delete(key);
          }
          if (tasks.length === 0 || generation !== viewportGeneration || staleGenRetries >= 2) {
            return;
          }
          // Backend PriorityThumbQueue keeps a monotonic generation across frontend reloads.
          // When accepted === 0, our local counter is behind the backend's; jump ahead with
          // a monotonic timestamp and retry the current viewport without weakening backend LIFO.
          staleGenRetries += 1;
          viewportGeneration = Math.max(viewportGeneration + 1, res.generation + 1, Date.now());
          if (latestViewport) {
            scheduleViewport(latestViewport);
          }
        })
        .catch((err: unknown) => {
          for (const task of tasks) {
            const key = variantKey(task.id, task.targetLod);
            if (pending.get(key) === now) pending.delete(key);
          }
          console.warn('[feature-lod-scheduler] Viewport thumbnail request failed:', err);
        });
    };

    const scheduleViewport = (viewport: Viewport): void => {
      latestViewport = viewport;
      if (throttleTimer !== null) clearTimeout(throttleTimer);
      throttleTimer = setTimeout(() => {
        throttleTimer = null;
        processViewport(viewport);
      }, config.viewportThrottleMs);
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
        ctx.on('fs:items-changed', ({ changes }) => {
          let dirty = false;
          for (const c of changes) {
            const aliases = knownPaths.get(normalizePath(c.path));
            if (!aliases) continue;
            for (const id of aliases) {
              forget(id);
              staleUrls.add(id);
              dirty = true;
            }
          }
          if (dirty && latestViewport) scheduleViewport(latestViewport);
        }),
        ctx.on('canvas:items-added', ({ items }) => {
          if (latestViewport) scheduleViewport(latestViewport);
          for (const item of items) {
            rtree.upsert(item);
          }
          updateStats({});
        }),
        ctx.on('canvas:items-updated', ({ items }) => {
          let dirty = false;
          for (const item of items) {
            const moved = rtree.upsert(item);
            const changed = sources.has(item.id) && sources.get(item.id) !== sourceKey(item);
            if (moved || changed || item.kind === 'folder' || item.kind === 'group') dirty = true;
          }
          if (dirty && latestViewport) scheduleViewport(latestViewport);
          updateStats({});
        }),
        ctx.on('canvas:items-removed', ({ ids }) => {
          for (const id of ids) {
            forget(id);
            setKnownPath(id, null);
            rtree.remove(id);
          }
          updateStats({});
        }),
        ctx.on('viewport:changed', ({ viewport }) => {
          scheduleViewport(viewport);
        }),
        ctx.on('thumb:batch-ready', ({ items, generation }) => {
          if (items.length === 0) {
            return;
          }
          const currentItems = ctx.canvasState.getState().items;
          const patches: Array<{ id: string } & Partial<CanvasItem>> = [];
          for (const ready of items) {
            const key = variantKey(ready.id, ready.lodLevel);
            const item = currentItems.get(ready.id);
            if (
              generation !== viewportGeneration ||
              !pending.has(key) ||
              !item ||
              sources.get(ready.id) !== sourceKey(item)
            ) {
              continue;
            }
            const version = ready.mtimeMs ?? getMtimeMs(item);
            const url = ready.cachePath
              ? ctx.bridge.toAssetUrl(ready.cachePath, ready.cacheVersion ?? (version > 0 ? version : undefined))
              : (ready.assetUrl ?? '');
            if (!url) continue;
            pending.delete(key);
            staleUrls.delete(ready.id);
            remember(ready.id, ready.lodLevel, url);
            // Late results can warm the cache but must not replace the chosen tier.
            if (targets.get(ready.id) !== ready.lodLevel) continue;
            patches.push({
              id: ready.id,
              displayUrl: url || null,
              loadedLod: ready.lodLevel,
            });
          }
          if (patches.length > 0) {
            ctx.canvasState.enqueueTransientPatches(patches);
            updateStats({});
          }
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
        pending.clear();
        sources.clear();
        staleUrls.clear();
        targets.clear();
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

export default featureLodSchedulerPlugin;
