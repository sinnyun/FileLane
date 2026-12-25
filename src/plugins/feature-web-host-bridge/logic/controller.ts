import type { Context } from 'cordis';
import type { CanvasItem, IndexedEntrySummary, ThumbReadyItem } from '@shared/domain';
import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import type { WebHostBridgeState, WebIndexEntry } from '../types';
import {
  buildSimulatedArchiveEntries,
  buildSimulatedDirectoryEntries,
  pickLocalDirectory,
} from './web-fs';

const STREAM_CHUNK_SIZE = 200;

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

export function createWebHostBridgeController(ctx: Context): WebHostBridgeController {
  let entries: WebIndexEntry[] = [];
  let previewById = new Map<string, string>();
  let scanSeq = 0;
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

  const revokePreviewUrls = (): void => {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of previewById.values()) {
        if (url.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore revoke errors
          }
        }
      }
    }
    previewById = new Map();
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

      // Push real blob URLs for any image entries immediately so thumbnails appear.
      const readyThumbs: ThumbReadyItem[] = [];
      for (const entry of slice) {
        if (entry.previewUrl) {
          readyThumbs.push({
            id: entry.id,
            lodLevel: 'lod1',
            cachePath: '',
            assetUrl: entry.previewUrl,
          });
        }
      }
      if (readyThumbs.length > 0) {
        ctx.emit(IPC_EVENTS.THUMB_BATCH_READY, {
          generation: scanSeq,
          items: readyThumbs,
        });
      }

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
    for (const entry of nextEntries) {
      if (entry.previewUrl) {
        previewById.set(entry.id, entry.previewUrl);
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
    cancelScan(taskId: string): boolean {
      if (!state.activeScanTaskIds.has(taskId)) {
        return false;
      }
      cancelledTasks.add(taskId);
      return true;
    },
    openQuickLook(item: CanvasItem): void {
      const previewUrl = item.displayUrl ?? previewById.get(item.id) ?? null;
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
  const backendEnabled: Record<string, boolean> = {
    fs_indexer: true,
    thumb_generator: true,
    archive_vfs: true,
    fs_watcher: true,
  };

  const mockDisposers: Array<() => void> = [];
  if (!ctx.bridge.isTauri()) {
    mockDisposers.push(
      ctx.bridge.setMockHandler(IPC_COMMANDS.HOST_GET_INFO, () => ({
        version: '0.1.0-web-bridge',
        appName: 'FileLane',
        platform: 'web',
        cacheDir: 'memory://cache',
        configDir: 'localStorage://config',
        enabledBackendPlugins: Object.entries(backendEnabled)
          .filter(([, enabled]) => enabled)
          .map(([id]) => id),
      })),
      ctx.bridge.setMockHandler(IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN, (req) => {
        const enabled = Boolean(req.enabled);
        backendEnabled[req.pluginId] = enabled;
        return { pluginId: req.pluginId, enabled, active: enabled };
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
      ctx.bridge.setMockHandler(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, (req) => {
        const ready: ThumbReadyItem[] = [];
        for (const task of req.items) {
          const url = previewById.get(task.id);
          if (url) {
            ready.push({
              id: task.id,
              lodLevel: task.targetLod,
              cachePath: '',
              assetUrl: url,
            });
          }
        }
        if (ready.length > 0) {
          ctx.emit(IPC_EVENTS.THUMB_BATCH_READY, {
            generation: req.generation,
            items: ready,
          });
        }
        return { accepted: req.items.length, generation: req.generation };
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
        entries = entries.map((entry) =>
          entry.path === req.sourcePath ? { ...entry, path: newPath } : entry,
        );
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
