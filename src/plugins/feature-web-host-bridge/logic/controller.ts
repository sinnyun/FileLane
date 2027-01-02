import type { Context } from 'cordis';
import type {
  CanvasItem,
  CanvasItemKind,
  IndexedEntrySummary,
  LODLevel,
  ThumbReadyItem,
  ThumbTaskDescriptor,
} from '@shared/domain';
import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import type { WebFileHandleLike, WebHostBridgeState, WebIndexEntry } from '../types';
import {
  buildSimulatedArchiveEntries,
  buildSimulatedDirectoryEntries,
  generateWebThumbnailUrl,
  isIgnoredEntryName,
  pickLocalDirectory,
} from './web-fs';

const STREAM_CHUNK_SIZE = 200;
const MAX_WEB_THUMB_CACHE = 320;

function normalizeDirPath(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized || (raw.startsWith('/') ? '/' : '');
}

function parentDirOf(rawPath: string): string {
  const normalized = normalizeDirPath(rawPath);
  const slash = normalized.lastIndexOf('/');
  if (slash < 0) {
    return '';
  }
  return slash === 0 ? '/' : normalized.slice(0, slash);
}

function childSortRank(kind: CanvasItemKind): number {
  switch (kind) {
    case 'folder':
    case 'group':
      return 0;
    case 'image':
      return 1;
    case 'note':
      return 2;
    case 'archive':
      return 3;
    case 'file':
      return 4;
  }
}

function targetMaxDimForLod(lod: LODLevel): number {
  switch (lod) {
    case 'lod0':
      return 96;
    case 'lod1':
      return 256;
    case 'lod2':
      return 1024;
    case 'original':
      return 2048;
  }
}

export interface WebHostBridgeController {
  getState: () => WebHostBridgeState;
  subscribe: (listener: () => void) => () => void;
  pickAndMountDirectory: () => Promise<boolean>;
  mountSimulatedDirectory: (rootPath: string) => { taskId: string; rootPath: string };
  queryIndex: (query: string, limit?: number, offset?: number) => {
    entries: IndexedEntrySummary[];
    totalIndexed: number;
    matched: number;
    elapsedMs: number;
  };
  listChildren: (
    parentPath: string,
    offset?: number,
    limit?: number,
    includeHidden?: boolean,
  ) => {
    parentPath: string;
    entries: IndexedEntrySummary[];
    totalCount: number;
    directFolderCount: number;
    directFileCount: number;
    totalRecursiveCount: number;
  };
  cancelScan: (taskId: string) => boolean;
  openQuickLook: (item: CanvasItem) => void;
  closeQuickLook: () => void;
  getPreviewUrl: (itemId: string) => string | null;
  dispose: () => void;
}

const controllers = new WeakMap<Context, WebHostBridgeController>();

function resolveKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

export function getWebHostBridgeController(ctx: Context): WebHostBridgeController | undefined {
  return controllers.get(resolveKey(ctx));
}

function stripPreviewUrl(entry: WebIndexEntry): IndexedEntrySummary {
  return {
    id: entry.id,
    path: entry.path,
    name: entry.name,
    kind: entry.kind,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    mimeType: entry.mimeType,
  };
}

interface ParentDirectoryBucket {
  entries: IndexedEntrySummary[];
  directFolderCount: number;
  directFileCount: number;
  totalRecursiveCount: number;
}

function buildDirectoryBuckets(entries: readonly WebIndexEntry[]): Map<string, ParentDirectoryBucket> {
  const buckets = new Map<string, ParentDirectoryBucket>();
  const ensure = (key: string): ParentDirectoryBucket => {
    let b = buckets.get(key);
    if (!b) {
      b = {
        entries: [],
        directFolderCount: 0,
        directFileCount: 0,
        totalRecursiveCount: 0,
      };
      buckets.set(key, b);
    }
    return b;
  };

  for (const entry of entries) {
    if (isIgnoredEntryName(entry.name)) {
      continue;
    }
    const parent = parentDirOf(entry.path);
    const bucket = ensure(parent);
    if (entry.kind === 'folder' || entry.kind === 'group') {
      bucket.directFolderCount += 1;
    } else {
      bucket.directFileCount += 1;
    }
    bucket.entries.push(stripPreviewUrl(entry));

    // Propagate recursive count up the ancestor chain in O(depth).
    let ancestor = parent;
    let guard = 0;
    while (guard < 64) {
      guard += 1;
      ensure(ancestor).totalRecursiveCount += 1;
      if (!ancestor || ancestor === '/') {
        break;
      }
      const nextAncestor = parentDirOf(ancestor);
      if (nextAncestor === ancestor) {
        break;
      }
      ancestor = nextAncestor;
    }
  }

  for (const bucket of buckets.values()) {
    bucket.entries.sort((a, b) => {
      const rankDiff = childSortRank(a.kind) - childSortRank(b.kind);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return a.name.localeCompare(b.name);
    });
  }

  return buckets;
}

export function createWebHostBridgeController(ctx: Context): WebHostBridgeController {
  let entries: WebIndexEntry[] = [];
  let dirBuckets = new Map<string, ParentDirectoryBucket>();
  let previewById = new Map<string, string>();
  const idByPathKey = new Map<string, string>();
  let fileById = new Map<string, File>();
  let fileHandleById = new Map<string, WebFileHandleLike>();

  const toPathKey = (sourcePath: string | null | undefined, mtimeMs: number): string =>
    sourcePath ? `${sourcePath.replace(/\\/g, '/').toLowerCase()}:${mtimeMs}` : '';
  const inflightThumbKeys = new Set<string>();
  let scanSeq = 0;
  let thumbGeneration = 0;
  const cancelledTasks = new Set<string>();
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  let state: WebHostBridgeState = {
    rootPath: null,
    entryCount: 0,
    isRealDirectory: false,
    quickLookItem: null,
    quickLookPreviewUrl: null,
    activeScanTaskIds: new Set(),
  };

  const emitChange = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const revokeUrlSafe = (url: string): void => {
    if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore revoke errors
      }
    }
  };

  const revokePreviewUrls = (): void => {
    for (const url of previewById.values()) {
      revokeUrlSafe(url);
    }
    previewById = new Map();
    fileById = new Map();
    fileHandleById = new Map();
    inflightThumbKeys.clear();
  };

  const resolveFileLazy = async (entryId: string): Promise<File | null> => {
    const cached = fileById.get(entryId);
    if (cached) {
      return cached;
    }
    const handle = fileHandleById.get(entryId);
    if (!handle) {
      return null;
    }
    try {
      const file = await handle.getFile();
      fileById.set(entryId, file);
      return file;
    } catch {
      return null;
    }
  };

  const rememberPreviewUrl = (id: string, url: string): void => {
    const prev = previewById.get(id);
    if (prev && prev !== url) {
      revokeUrlSafe(prev);
      previewById.delete(id);
    }
    previewById.set(id, url);
    if (previewById.size > MAX_WEB_THUMB_CACHE) {
      const oldestKey = previewById.keys().next().value;
      if (oldestKey && oldestKey !== id) {
        const oldestUrl = previewById.get(oldestKey);
        if (oldestUrl) {
          revokeUrlSafe(oldestUrl);
        }
        previewById.delete(oldestKey);
      }
    }
  };

  const previewKey = (id: string, lod: LODLevel) =>
    lod === 'lod1' ? id : `canvas:${lod}:${id}`;

  const scheduleLazyThumbnails = (
    generation: number | undefined,
    tasks: readonly ThumbTaskDescriptor[],
  ): void => {
    const isBackground = generation === undefined;
    const emitGeneration = isBackground ? thumbGeneration : generation;
    if (!isBackground) {
      thumbGeneration = Math.max(thumbGeneration, generation);
    }
    const immediate: ThumbReadyItem[] = [];
    const pending: ThumbTaskDescriptor[] = [];

    for (const task of tasks) {
      const pathKey = toPathKey(task.sourcePath, task.mtimeMs);
      const canonicalId =
        previewById.has(previewKey(task.id, task.targetLod))
          ? task.id
          : pathKey
            ? idByPathKey.get(pathKey)
            : undefined;
      const existing = canonicalId ? previewById.get(previewKey(canonicalId, task.targetLod)) : undefined;
      if (existing) {
        immediate.push({
          id: task.id,
          lodLevel: task.targetLod,
          cachePath: '',
          assetUrl: existing,
        });
        continue;
      }
      if (pathKey && (fileById.has(task.id) || fileHandleById.has(task.id))) {
        idByPathKey.set(pathKey, task.id);
      }
      const resolvedSourceId =
        fileById.has(task.id) || fileHandleById.has(task.id)
          ? task.id
          : pathKey
            ? idByPathKey.get(pathKey)
            : undefined;
      if (resolvedSourceId && (fileById.has(resolvedSourceId) || fileHandleById.has(resolvedSourceId))) {
        const inflightKey = `${task.id}:${task.targetLod}`;
        if (!inflightThumbKeys.has(inflightKey)) {
          inflightThumbKeys.add(inflightKey);
          pending.push(task);
        }
      }
    }

    if (immediate.length > 0) {
      ctx.emit(IPC_EVENTS.THUMB_BATCH_READY, { generation: emitGeneration, items: immediate });
    }

    if (pending.length === 0) {
      return;
    }

    // Generate downscaled thumbnails with bounded concurrency so UI stays responsive.
    const batchSize = 6;
    const runNext = async (startIdx: number): Promise<void> => {
      if (!isBackground && emitGeneration < thumbGeneration) {
        for (let i = startIdx; i < pending.length; i += 1) {
          const item = pending[i];
          if (item) {
            inflightThumbKeys.delete(`${item.id}:${item.targetLod}`);
          }
        }
        return;
      }
      const slice = pending.slice(startIdx, startIdx + batchSize);
      const ready: ThumbReadyItem[] = [];
      await Promise.all(
        slice.map(async (task) => {
          try {
            const pathKey = toPathKey(task.sourcePath, task.mtimeMs);
            const resolvedId =
              fileById.has(task.id) || fileHandleById.has(task.id)
                ? task.id
                : pathKey
                  ? (idByPathKey.get(pathKey) ?? task.id)
                  : task.id;
            const file = await resolveFileLazy(resolvedId);
            if (!file) {
              return;
            }
            const url = await generateWebThumbnailUrl(file, targetMaxDimForLod(task.targetLod));
            if (url) {
              rememberPreviewUrl(previewKey(resolvedId, task.targetLod), url);
              if (pathKey) {
                idByPathKey.set(pathKey, resolvedId);
              }
              ready.push({
                id: task.id,
                lodLevel: task.targetLod,
                cachePath: '',
                assetUrl: url,
              });
            }
          } finally {
            inflightThumbKeys.delete(`${task.id}:${task.targetLod}`);
          }
        }),
      );
      if (ready.length > 0) {
        ctx.emit(IPC_EVENTS.THUMB_BATCH_READY, { generation: emitGeneration, items: ready });
      }
      if (startIdx + batchSize < pending.length) {
        const timer = setTimeout(() => {
          activeTimers.delete(timer);
          void runNext(startIdx + batchSize);
        }, 0);
        activeTimers.add(timer);
      }
    };

    void runNext(0);
  };

  const streamEntries = (rootPath: string, nextEntries: WebIndexEntry[], isReal: boolean): string => {
    scanSeq += 1;
    const taskId = `web-scan-${scanSeq}`;
    const startMs = Date.now();
    const nextActive = new Set(state.activeScanTaskIds);
    nextActive.add(taskId);

    state = {
      ...state,
      rootPath,
      entryCount: nextEntries.length,
      isRealDirectory: isReal,
      activeScanTaskIds: nextActive,
    };
    emitChange();

    const finishTask = (emittedCount: number, cancelled: boolean): void => {
      const remaining = new Set(state.activeScanTaskIds);
      remaining.delete(taskId);
      state = { ...state, activeScanTaskIds: remaining };
      emitChange();

      ctx.emit(IPC_EVENTS.FS_SCAN_COMPLETE, {
        taskId,
        rootPath,
        totalIndexed: nextEntries.length,
        emittedCount,
        elapsedMs: Date.now() - startMs,
        cancelled,
      });
    };

    if (nextEntries.length === 0) {
      finishTask(0, false);
      return taskId;
    }

    const pushChunk = (offset: number): void => {
      if (cancelledTasks.has(taskId)) {
        cancelledTasks.delete(taskId);
        finishTask(offset, true);
        return;
      }
      const slice = nextEntries.slice(offset, offset + STREAM_CHUNK_SIZE);
      const summaries = slice.map(stripPreviewUrl);
      const nextOffset = offset + slice.length;

      ctx.emit(IPC_EVENTS.FS_CHUNK_READY, {
        taskId,
        rootPath,
        entries: summaries,
        totalIndexed: nextEntries.length,
        windowTruncated: false,
      });

      if (nextOffset < nextEntries.length) {
        const timer = setTimeout(() => {
          activeTimers.delete(timer);
          pushChunk(nextOffset);
        }, 0);
        activeTimers.add(timer);
      } else {
        finishTask(nextOffset, false);
      }
    };

    pushChunk(0);
    return taskId;
  };

  const replaceIndex = (rootPath: string, nextEntries: WebIndexEntry[], isReal: boolean): string => {
    revokePreviewUrls();
    entries = nextEntries;
    dirBuckets = buildDirectoryBuckets(nextEntries);
    for (const entry of nextEntries) {
      if (entry.previewUrl) {
        previewById.set(entry.id, entry.previewUrl);
      }
      if (entry.file) {
        fileById.set(entry.id, entry.file);
      }
      if (entry.fileHandle) {
        fileHandleById.set(entry.id, entry.fileHandle);
      }
    }
    ctx.canvasState.setWorkspaceMeta(rootPath.split(/[\\/]/).filter(Boolean).pop() || rootPath, rootPath);
    ctx.canvasState.setScanState(null, true);
    return streamEntries(rootPath, nextEntries, isReal);
  };

  const controller: WebHostBridgeController = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async pickAndMountDirectory(): Promise<boolean> {
      const picked = await pickLocalDirectory();
      if (!picked) {
        return false;
      }
      replaceIndex(picked.rootName, picked.entries, true);
      ctx.ui.pushToast(
        `已挂载本地目录「${picked.rootName}」，共 ${picked.entries.length} 项`,
        'success',
        2600,
      );
      return true;
    },
    mountSimulatedDirectory(rootPath: string) {
      const trimmed = rootPath.trim() || '/mock/workspace';
      const normalized =
        state.isRealDirectory && state.rootPath === trimmed && entries.length > 0
          ? entries
          : buildSimulatedDirectoryEntries(trimmed);
      const isReal = state.isRealDirectory && state.rootPath === trimmed && entries.length > 0;
      const taskId = replaceIndex(trimmed, normalized, isReal);
      if (!isReal) {
        ctx.ui.pushToast(
          '网页模式已加载模拟目录流（点击「选本地目录」可读取真实文件）',
          'info',
          3200,
        );
      }
      return { taskId, rootPath: trimmed };
    },
    queryIndex(query: string, limit = 100, offset = 0) {
      const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const needle = query.trim().toLowerCase();
      const filtered = needle
        ? entries.filter(
            (entry) =>
              entry.name.toLowerCase().includes(needle) ||
              entry.path.toLowerCase().includes(needle),
          )
        : entries;
      const slice = filtered.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, limit));
      const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - start;
      return {
        entries: slice.map(stripPreviewUrl),
        totalIndexed: entries.length,
        matched: filtered.length,
        elapsedMs,
      };
    },
    listChildren(parentPath: string, offset = 0, limit = 100, includeHidden = false) {
      const normalizedParent = normalizeDirPath(parentPath);
      const safeOffset = Math.max(0, offset);
      const safeLimit = Math.max(1, Math.min(500, limit));

      // O(1) fast path via pre-sorted directory bucket index (default includeHidden=false).
      if (!includeHidden) {
        const bucket = dirBuckets.get(normalizedParent);
        if (!bucket) {
          return {
            parentPath,
            entries: [],
            totalCount: 0,
            directFolderCount: 0,
            directFileCount: 0,
            totalRecursiveCount: 0,
          };
        }
        return {
          parentPath,
          entries: bucket.entries.slice(safeOffset, safeOffset + safeLimit),
          totalCount: bucket.entries.length,
          directFolderCount: bucket.directFolderCount,
          directFileCount: bucket.directFileCount,
          totalRecursiveCount: bucket.totalRecursiveCount,
        };
      }

      const childPrefix = normalizedParent ? `${normalizedParent}/` : '';
      const direct: IndexedEntrySummary[] = [];
      let directFolderCount = 0;
      let directFileCount = 0;
      let totalRecursiveCount = 0;

      for (const entry of entries) {
        const entryParent = parentDirOf(entry.path);
        const isDirect = entryParent === normalizedParent;
        const isDescendant = isDirect || (childPrefix.length > 0 && entryParent.startsWith(childPrefix));
        if (isDescendant) {
          totalRecursiveCount += 1;
        }
        if (!isDirect) {
          continue;
        }
        if (entry.kind === 'folder' || entry.kind === 'group') {
          directFolderCount += 1;
        } else {
          directFileCount += 1;
        }
        direct.push(stripPreviewUrl(entry));
      }

      direct.sort((a, b) => {
        const rankDiff = childSortRank(a.kind) - childSortRank(b.kind);
        if (rankDiff !== 0) {
          return rankDiff;
        }
        return a.name.localeCompare(b.name);
      });

      return {
        parentPath,
        entries: direct.slice(safeOffset, safeOffset + safeLimit),
        totalCount: direct.length,
        directFolderCount,
        directFileCount,
        totalRecursiveCount,
      };
    },
    cancelScan(taskId: string): boolean {
      if (!state.activeScanTaskIds.has(taskId)) {
        return false;
      }
      cancelledTasks.add(taskId);
      return true;
    },
    openQuickLook(item: CanvasItem): void {
      let previewUrl = item.displayUrl ?? previewById.get(item.id) ?? null;
      if (!previewUrl) {
        const file = fileById.get(item.id);
        if (file && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          try {
            previewUrl = URL.createObjectURL(file);
            rememberPreviewUrl(item.id, previewUrl);
          } catch {
            previewUrl = null;
          }
        } else if (fileHandleById.has(item.id)) {
          const targetId = item.id;
          void resolveFileLazy(targetId).then((lazyFile) => {
            if (!lazyFile || state.quickLookItem?.id !== targetId) {
              return;
            }
            if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
              try {
                const lazyUrl = URL.createObjectURL(lazyFile);
                rememberPreviewUrl(targetId, lazyUrl);
                state = { ...state, quickLookPreviewUrl: lazyUrl };
                emitChange();
              } catch {
                // ignore
              }
            }
          });
        }
      }
      state = {
        ...state,
        quickLookItem: item,
        quickLookPreviewUrl: previewUrl,
      };
      emitChange();
      ctx.emit(IPC_EVENTS.QUICKLOOK_TARGET_CHANGED, { item });
    },
    closeQuickLook(): void {
      if (!state.quickLookItem) {
        return;
      }
      state = {
        ...state,
        quickLookItem: null,
        quickLookPreviewUrl: null,
      };
      emitChange();
      ctx.emit(IPC_EVENTS.QUICKLOOK_TARGET_CHANGED, { item: null });
    },
    getPreviewUrl(itemId: string): string | null {
      return previewById.get(itemId) ?? null;
    },
    dispose(): void {
      for (const timer of activeTimers) {
        clearTimeout(timer);
      }
      activeTimers.clear();
      cancelledTasks.clear();
      revokePreviewUrls();
      entries = [];
      listeners.clear();
      controllers.delete(resolveKey(ctx));
    },
  };

  // Register mock IPC handlers only when not running inside the Tauri desktop host.
  const defaultBackendIds = ['fs_indexer', 'thumb_generator', 'archive_vfs', 'fs_watcher'];
  const mockDisposers: Array<() => void> = [];
  if (!ctx.bridge.isTauri()) {
    mockDisposers.push(
      // The bridge owns the simulated config. This plugin contributes runtime metadata
      // only; maintaining a second toggle map made reads disagree with the settings.
      ctx.bridge.setMockHandler(IPC_COMMANDS.HOST_GET_INFO, async () => {
        const { backend } = await ctx.bridge.invoke(IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG, undefined);
        return {
          version: '0.1.0-web-bridge',
          appName: 'FileLane',
          platform: 'web',
          cacheDir: 'memory://cache',
          configDir: 'memory://config',
          registeredBackendPlugins: [...defaultBackendIds],
          enabledBackendPlugins: [...defaultBackendIds]
            .filter(id => backend[id]?.enabled ?? true),
        };
      }),
      ctx.bridge.setMockHandler(IPC_COMMANDS.FS_SCAN_DIRECTORY, (req) =>
        controller.mountSimulatedDirectory(req.rootPath),
      ),
      ctx.bridge.setMockHandler(IPC_COMMANDS.FS_CANCEL_SCAN, (req) => ({
        cancelled: controller.cancelScan(req.taskId),
        taskId: req.taskId,
      })),
      ctx.bridge.setMockHandler(IPC_COMMANDS.FS_QUERY_INDEX, (req) =>
        controller.queryIndex(req.query, req.limit, req.offset),
      ),
      ctx.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, (req) =>
        controller.listChildren(req.parentPath, req.offset, req.limit, req.includeHidden),
      ),
      ctx.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_DRIVES, () => {
        if (!state.rootPath) {
          return { drives: [] };
        }
        const name = state.rootPath.split(/[\\/]/).filter(Boolean).pop() || state.rootPath;
        return {
          drives: [
            {
              name,
              path: state.rootPath,
              label: state.isRealDirectory ? `本地目录 (${name})` : `模拟目录 (${name})`,
            },
          ],
        };
      }),
      ctx.bridge.setMockHandler(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, (req) => {
        scheduleLazyThumbnails(req.generation, req.items);
        return { accepted: req.items.length, generation: req.generation };
      }),
      ctx.bridge.setMockHandler(IPC_COMMANDS.THUMB_REQUEST_BATCH, (req) => {
        scheduleLazyThumbnails(req.generation, req.items);
        return { queued: req.items.length };
      }),
      ctx.bridge.setMockHandler(IPC_COMMANDS.ARCHIVE_LIST_ENTRIES, (req) => {
        const archiveEntries = buildSimulatedArchiveEntries(req.archivePath);
        return {
          archivePath: req.archivePath,
          entries: req.imagesOnly ? archiveEntries.filter((entry) => entry.isImage) : archiveEntries,
          totalEntries: archiveEntries.length,
        };
      }),
      ctx.bridge.setMockHandler(IPC_COMMANDS.HOST_OPEN_QUICKLOOK, (req) => {
        controller.openQuickLook(req.item);
        return { opened: true, windowLabel: 'web-quicklook' };
      }),
      ctx.bridge.setMockHandler(IPC_COMMANDS.HOST_CLOSE_QUICKLOOK, () => {
        controller.closeQuickLook();
        return { closed: true };
      }),
      ctx.bridge.setMockHandler(IPC_COMMANDS.HOST_PICK_DIRECTORY, async () => {
        const mounted = await controller.pickAndMountDirectory();
        return { path: mounted ? controller.getState().rootPath : null };
      }),
      ctx.bridge.setMockHandler(IPC_COMMANDS.FS_MOVE_ENTRY, (req) => {
        const sep = req.targetDir.includes('\\') ? '\\' : '/';
        const name =
          req.entryName || req.sourcePath.split(/[\\/]/).filter(Boolean).pop() || 'file';
        const cleanDir = req.targetDir.replace(/[\\/]+$/, '');
        const newPath = `${cleanDir}${sep}${name}`;
        const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
        const srcNorm = norm(req.sourcePath);
        entries = entries.map((entry) =>
          norm(entry.path) === srcNorm ? { ...entry, path: newPath } : entry,
        );
        dirBuckets = buildDirectoryBuckets(entries);
        emitChange();
        return { moved: true, oldPath: req.sourcePath, newPath, simulated: true };
      }),
    );
  }

  const origDispose = controller.dispose;
  controller.dispose = () => {
    for (const disposeMock of mockDisposers) {
      disposeMock();
    }
    origDispose();
  };

  controllers.set(resolveKey(ctx), controller);
  return controller;
}
