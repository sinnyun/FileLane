import { acquireDirectoryWatch } from '../services/directoryWatch';
import { excludedDirectories, prewarmThumbs } from '../services/filePreferences';
import type { Context } from 'cordis';
import type { IndexedEntrySummary, ThumbTaskDescriptor } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../services/bridge.service';
import type { TaskService } from '../services/task.service';
import { normalizePathKey } from './projectStore';

const THUMB_DESIGN_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'ico',
  'avif',
  'heic',
  'heif',
  'tif',
  'tiff',
  'psd',
  'psb',
  'ai',
  'eps',
  'raw',
  'dng',
  'cr2',
  'cr3',
  'nef',
  'arw',
]);

const PREWARM_BATCH_SIZE = 32;
const PREWARM_IDLE_DELAY_MS = 1500;

export function isThumbPrewarmCandidate(entry: IndexedEntrySummary): boolean {
  if (entry.kind === 'folder' || entry.kind === 'group') {
    return false;
  }
  const normalizedPath = entry.path.replace(/\\/g, '/').toLowerCase();
  if (normalizedPath.includes('/.filelane/')) {
    return false;
  }
  if (entry.kind === 'image') {
    return true;
  }
  const dot = entry.name.lastIndexOf('.');
  if (dot < 0) {
    return false;
  }
  const ext = entry.name.slice(dot + 1).toLowerCase();
  return THUMB_DESIGN_EXTENSIONS.has(ext);
}

export function entryToThumbDescriptor(
  entry: IndexedEntrySummary,
  targetLod: ThumbTaskDescriptor['targetLod'] = 'lod1',
): ThumbTaskDescriptor {
  return {
    id: entry.id,
    sourcePath: entry.path,
    archiveSource: null,
    mtimeMs: entry.mtimeMs,
    targetLod,
  };
}

export interface ProjectBackgroundSyncOptions {
  ctx: Context;
  bridge: BridgeService;
  tasks: TaskService;
  rootPath: string;
  projectName: string;
  /** Skip full background scan if already warmed in this session (still watches live changes). */
  prewarm?: boolean;
  /** Override idle delay before launching background scan (default 600ms). */
  idleDelayMs?: number;
}

/**
 * Coordinates two background responsibilities for an active project:
 * 1. Real-time directory watching (`fs:watch-directory` + `fs:items-changed`),
 *    incrementally extracting mirrored thumbnails for created/modified files.
 * 2. Idle low-priority full thumbnail pre-warming (`fs:scan-directory` ->
 *    `thumb:request-batch` with `generation: undefined`), yielding strictly to
 *    canvas viewport thumbnails queued via `thumb:set-priority-viewport`.
 */
export function startProjectBackgroundSync({
  ctx,
  bridge,
  tasks,
  rootPath,
  projectName,
  prewarm = true,
  idleDelayMs = PREWARM_IDLE_DELAY_MS,
}: ProjectBackgroundSyncOptions): () => void {
  let disposed = false;
  let activeScanTaskId: string | null = null;
  let queuedCount = 0;
  let uiTaskId: string | null = null;
  const rootKey = normalizePathKey(rootPath);

  const isUnderRoot = (candidate: string): boolean => {
    const key = normalizePathKey(candidate);
    return key === rootKey || key.startsWith(`${rootKey}/`);
  };

  const enqueueBackgroundThumbs = (entries: readonly IndexedEntrySummary[]) => {
    if (disposed || !prewarmThumbs.value || entries.length === 0) {
      return;
    }
    const candidates = entries.filter(isThumbPrewarmCandidate);
    if (candidates.length === 0) {
      return;
    }
    for (let i = 0; i < candidates.length; i += PREWARM_BATCH_SIZE) {
      const batch = candidates.slice(i, i + PREWARM_BATCH_SIZE).map((entry) =>
        entryToThumbDescriptor(entry, 'lod1'),
      );
      queuedCount += batch.length;
      // generation: undefined + silent: true places jobs in the single-threaded
      // low-impact background prewarm worker so foreground viewport/folder thumbnails
      // always run first without IPC chatter or lazyThumbStore eviction.
      void bridge.invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, {
        items: batch,
        silent: true,
      });
    }
    if (uiTaskId) {
      tasks.updateTask(uiTaskId, {
        detail: `已后台排队 ${queuedCount} 张缩略图`,
        completed: queuedCount,
        total: Math.max(queuedCount, 1),
      });
    }
  };

  // 1. Start real-time file system watching for this project root.
  const releaseWatch = acquireDirectoryWatch(bridge, rootPath, true);

  // 2. React to live file changes by queuing mirrored thumbnails for new/updated files.
  const disposeItemsChanged = ctx.on('fs:items-changed', (payload) => {
    if (disposed) {
      return;
    }
    if (payload.rootPath && !isUnderRoot(payload.rootPath)) {
      return;
    }
    const changedEntries: IndexedEntrySummary[] = [];
    for (const change of payload.changes) {
      if ((change.kind === 'created' || change.kind === 'modified') && change.entry) {
        if (isUnderRoot(change.entry.path)) {
          changedEntries.push(change.entry);
        }
      }
    }
    if (changedEntries.length > 0) {
      enqueueBackgroundThumbs(changedEntries);
    }
  });

  // 3. Stream directory entries and pre-warm thumbnails during idle time.
  const disposeChunk = ctx.on('fs:chunk-ready', (payload) => {
    if (disposed || !prewarm) {
      return;
    }
    if (activeScanTaskId && payload.taskId !== activeScanTaskId) {
      return;
    }
    if (!isUnderRoot(payload.rootPath)) {
      return;
    }
    enqueueBackgroundThumbs(payload.entries);
  });

  const disposeComplete = ctx.on('fs:scan-complete', (payload) => {
    if (disposed || !prewarm) {
      return;
    }
    if (activeScanTaskId && payload.taskId !== activeScanTaskId) {
      return;
    }
    if (!isUnderRoot(payload.rootPath)) {
      return;
    }
    if (uiTaskId) {
      tasks.completeTask(
        uiTaskId,
        queuedCount > 0
          ? `已预热排队 ${queuedCount} 张缩略图（实时监控中）`
          : '目录扫描完成（实时监控中）',
      );
      uiTaskId = null;
    }
    activeScanTaskId = null;
  });

  let delayTimer: ReturnType<typeof setTimeout> | null = null;
  if (prewarm) {
    delayTimer = setTimeout(() => {
      delayTimer = null;
      if (disposed) {
        return;
      }
      uiTaskId = tasks.startTask({
        category: 'thumbnail',
        title: `后台扫描项目 · ${projectName}`,
        detail: '正在建立文件索引…',
        total: 0,
        completed: 0,
      });
      const excludedDirs = excludedDirectories();
      void bridge
        .invoke(IPC_COMMANDS.FS_SCAN_DIRECTORY, {
          rootPath,
          ...(excludedDirs.length ? { excludedDirs } : {}),
        })
        .then((res) => {
          if (disposed) {
            void bridge.invoke(IPC_COMMANDS.FS_CANCEL_SCAN, { taskId: res.taskId });
            return;
          }
          activeScanTaskId = res.taskId;
        })
        .catch(() => {
          if (uiTaskId) {
            tasks.failTask(uiTaskId, '启动后台扫描失败');
            uiTaskId = null;
          }
        });
    }, idleDelayMs);
  }

  return () => {
    disposed = true;
    if (delayTimer !== null) {
      clearTimeout(delayTimer);
      delayTimer = null;
    }
    disposeItemsChanged();
    disposeChunk();
    disposeComplete();
    if (activeScanTaskId) {
      void bridge.invoke(IPC_COMMANDS.FS_CANCEL_SCAN, { taskId: activeScanTaskId });
      activeScanTaskId = null;
    }
    if (uiTaskId) {
      tasks.cancelTask(uiTaskId, '已切换项目，停止后台扫描');
      uiTaskId = null;
    }
    releaseWatch();
  };
}
