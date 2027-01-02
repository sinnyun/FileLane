import type { Context } from 'cordis';
import type { FsChangeEvent, IndexedEntrySummary } from '@shared/domain';
import { defaultNormalizePath, inNormalizedDirectory } from './format';

export const MAX_FOLDER_PREVIEW_IMAGES = 4;

const MAX_SCAN_DIRS = 8;
const MAX_SCAN_DEPTH = 2;
const SCAN_PAGE_LIMIT = 60;
const MAX_CONCURRENT_SCANS = 3;
const MAX_CACHE_ENTRIES = 300;
const MAX_THUMB_URL_ENTRIES = 512;
const ERROR_RETRY_MS = 15_000;

export type FolderChildrenFetcher = (
  parentPath: string,
  offset: number,
  limit: number,
) => Promise<{ entries: IndexedEntrySummary[]; totalCount: number }>;

interface CacheEntry {
  status: 'done' | 'error';
  images: IndexedEntrySummary[];
  /** Normalized folder paths scanned to derive this result (for targeted invalidation). */
  scannedDirs: string[];
  retryAfter?: number;
}

const previewCache = new Map<string, CacheEntry>();
type Scan = { cancelled: boolean; dirs: Set<string>; task?: Promise<IndexedEntrySummary[]> };
const inFlight = new Map<string, Scan>();
const thumbUrlCache = new Map<string, { url: string; path: string }>();
const invalidationListeners = new Set<(keys: ReadonlySet<string>) => void>();
const contextWatchers = new WeakSet<Context>();

let activeScans = 0;
const scanQueue: Array<() => void> = [];

function enqueueScan<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      activeScans += 1;
      void task()
        .then(resolve, reject)
        .finally(() => {
          activeScans -= 1;
          const next = scanQueue.shift();
          if (next) next();
        });
    };
    if (activeScans < MAX_CONCURRENT_SCANS) {
      run();
    } else {
      scanQueue.push(run);
    }
  });
}

export function isSvgPreviewEntry(entry: Pick<IndexedEntrySummary, 'mimeType' | 'path' | 'name'>): boolean {
  return (
    entry.mimeType === 'image/svg+xml' ||
    entry.path.toLowerCase().endsWith('.svg') ||
    entry.name.toLowerCase().endsWith('.svg')
  );
}

function touchCache(key: string, entry: CacheEntry) {
  previewCache.delete(key);
  previewCache.set(key, entry);
  while (previewCache.size > MAX_CACHE_ENTRIES) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
}

export function getCachedFolderPreviewEntries(
  folderPath: string,
  maxImages = MAX_FOLDER_PREVIEW_IMAGES,
): IndexedEntrySummary[] | null {
  const key = defaultNormalizePath(folderPath);
  if (!key) return null;
  const cached = previewCache.get(key);
  if (!cached) return null;
  if (cached.status === 'error') {
    if (Date.now() < (cached.retryAfter ?? 0)) {
      return [];
    }
    previewCache.delete(key);
    return null;
  }
  touchCache(key, cached);
  return cached.images.slice(0, maxImages);
}

type ThumbSource = Pick<IndexedEntrySummary, 'id' | 'path' | 'mtimeMs' | 'size'>;
export function getFolderThumbCacheKey(entry: ThumbSource, provider = ''): string {
  return JSON.stringify([entry.id, defaultNormalizePath(entry.path), entry.mtimeMs, entry.size, provider]);
}

export function getCachedFolderThumbUrl(entry: ThumbSource, provider = ''): string | undefined {
  const key = getFolderThumbCacheKey(entry, provider);
  const hit = thumbUrlCache.get(key);
  if (!hit) return undefined;
  thumbUrlCache.delete(key);
  thumbUrlCache.set(key, hit);
  return hit.url;
}

export function rememberFolderThumbUrl(entry: ThumbSource, url: string, provider = '') {
  if (!url || url.startsWith('blob:')) return;
  const key = getFolderThumbCacheKey(entry, provider);
  thumbUrlCache.delete(key);
  thumbUrlCache.set(key, { url, path: defaultNormalizePath(entry.path) });
  while (thumbUrlCache.size > MAX_THUMB_URL_ENTRIES) {
    const oldest = thumbUrlCache.keys().next().value;
    if (oldest === undefined) break;
    thumbUrlCache.delete(oldest);
  }
}

export function deleteCachedFolderThumbUrl(entry: ThumbSource, provider = '') {
  thumbUrlCache.delete(getFolderThumbCacheKey(entry, provider));
}

function parentDirKey(normPath: string): string {
  const slash = normPath.lastIndexOf('/');
  if (slash <= 0) return '';
  return normPath.slice(0, slash);
}

export function invalidateFolderPreviewForChanges(
  changes: readonly FsChangeEvent[],
  rescanRequired = false,
  rootPath?: string,
): void {
  if (!changes.length && !rescanRequired) return;
  const paths = new Set(changes.map(c => defaultNormalizePath(c.path)).filter(Boolean));
  const dirs = new Set([...paths].map(parentDirKey));
  const root = rootPath ? defaultNormalizePath(rootPath) : '';
  const inRescan = (path: string) => rescanRequired && Boolean(rootPath) && inNormalizedDirectory(path, root);
  // All provider variants of a changed source are stale, even if its directory
  // entry has fallen out of the smaller scan cache.
  for (const [key, value] of thumbUrlCache) {
    if (paths.has(value.path) || inRescan(value.path)) thumbUrlCache.delete(key);
  }
  const affected = (scanned: Iterable<string>) => {
    for (const dir of scanned) if (dirs.has(dir) || paths.has(dir) || inRescan(dir)) return true;
    return false;
  };
  const invalidated = new Set<string>();
  for (const [key, entry] of previewCache) {
    if (!affected(entry.scannedDirs)) continue;
    previewCache.delete(key);
    invalidated.add(key);
  }
  for (const [key, scan] of inFlight) {
    if (!affected(scan.dirs)) continue;
    scan.cancelled = true;
    inFlight.delete(key);
    invalidated.add(key);
  }
  if (invalidated.size) for (const listener of invalidationListeners) listener(invalidated);
}

export function subscribeFolderPreviewInvalidation(
  listener: (keys: ReadonlySet<string>) => void,
  ctx?: Context,
): () => void {
  invalidationListeners.add(listener);
  // The scan cache survives switching views. Keep its existing Cordis event
  // subscription for the Context lifetime too; this does not open an OS watcher.
  if (ctx && !contextWatchers.has(ctx)) {
    ctx.on('fs:items-changed', ({ changes, rescanRequired, rootPath }) => {
      invalidateFolderPreviewForChanges(changes, rescanRequired, rootPath);
    });
    contextWatchers.add(ctx);
  }
  return () => { invalidationListeners.delete(listener); };
}

/**
 * Bounded shallow-first BFS that finds up to `MAX_FOLDER_PREVIEW_IMAGES`
 * representative image entries inside `folderPath` (preferring raster images,
 * falling back to SVGs if no raster images are found within the scan budget).
 */
export function loadFolderPreviewEntries(
  folderPath: string,
  listChildren: FolderChildrenFetcher,
  maxImages = MAX_FOLDER_PREVIEW_IMAGES,
): Promise<IndexedEntrySummary[]> {
  const key = defaultNormalizePath(folderPath);
  if (!key) return Promise.resolve([]);

  const cached = previewCache.get(key);
  if (cached) {
    if (cached.status === 'done') {
      touchCache(key, cached);
      return Promise.resolve(cached.images.slice(0, maxImages));
    }
    if (Date.now() < (cached.retryAfter ?? 0)) {
      return Promise.resolve([]);
    }
    previewCache.delete(key);
  }

  const pending = inFlight.get(key);
  if (pending?.task) {
    return pending.task.then((images) => images.slice(0, maxImages));
  }

  const scan: Scan = { cancelled: false, dirs: new Set([key]) };
  inFlight.set(key, scan);
  const task = enqueueScan(async () => {
    const queue: Array<{ path: string; depth: number }> = [{ path: folderPath, depth: 0 }];
    const visited = new Set<string>();
    const scannedDirs: string[] = [];
    const rasterImages: IndexedEntrySummary[] = [];
    const svgImages: IndexedEntrySummary[] = [];
    let failedRoot = false;

    while (
      !scan.cancelled && queue.length > 0 &&
      visited.size < MAX_SCAN_DIRS &&
      rasterImages.length < MAX_FOLDER_PREVIEW_IMAGES
    ) {
      const current = queue.shift()!;
      const normDir = defaultNormalizePath(current.path);
      if (!normDir || visited.has(normDir)) continue;
      visited.add(normDir);
      scannedDirs.push(normDir);
      scan.dirs.add(normDir);

      try {
        const page = await listChildren(current.path, 0, SCAN_PAGE_LIMIT);
        for (const entry of page.entries) {
          if (entry.kind === 'image') {
            if (isSvgPreviewEntry(entry)) {
              if (svgImages.length < MAX_FOLDER_PREVIEW_IMAGES) {
                svgImages.push(entry);
              }
            } else if (rasterImages.length < MAX_FOLDER_PREVIEW_IMAGES) {
              rasterImages.push(entry);
              if (rasterImages.length >= MAX_FOLDER_PREVIEW_IMAGES) {
                break;
              }
            }
          } else if (entry.kind === 'folder' && current.depth < MAX_SCAN_DEPTH) {
            queue.push({ path: entry.path, depth: current.depth + 1 });
          }
        }
      } catch {
        if (current.depth === 0) {
          failedRoot = true;
          break;
        }
      }
    }

    if (scan.cancelled) return [];
    if (failedRoot) {
      touchCache(key, {
        status: 'error',
        images: [],
        scannedDirs,
        retryAfter: Date.now() + ERROR_RETRY_MS,
      });
      return [];
    }

    const images = [...rasterImages];
    for (const svg of svgImages) {
      if (images.length >= MAX_FOLDER_PREVIEW_IMAGES) break;
      images.push(svg);
    }

    touchCache(key, {
      status: 'done',
      images,
      scannedDirs,
    });
    return images;
  }).finally(() => {
    if (inFlight.get(key) === scan) inFlight.delete(key);
  });

  scan.task = task;
  return task.then((images) => images.slice(0, maxImages));
}

export function forgetFolderThumbUrls(): void {
  thumbUrlCache.clear();
  previewCache.clear();
}

export function clearFolderPreviewCache(): void {
  previewCache.clear();
  for (const scan of inFlight.values()) scan.cancelled = true;
  inFlight.clear();
  thumbUrlCache.clear();
}
