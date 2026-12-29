import { indexBuild, prewarmThumbs } from '../services/filePreferences';
import { describe, expect, it, vi } from 'vitest';
import type { Context } from 'cordis';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { FrontendKernel } from '../kernel';
import { featurePhotowallPlugin } from '@plugins/feature-photowall';
import type { BridgeService } from '../services/bridge.service';
import type { TaskService } from '../services/task.service';
import {
  isThumbPrewarmCandidate,
  startProjectBackgroundSync,
} from '../shell/projectBackgroundSync';
import { createProjectRootDocument, makeProjectRecord } from '../shell/projectStore';

function createFakeCtx() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const on = vi.fn((event: string, fn: (payload: unknown) => void) => {
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    set.add(fn);
    return () => {
      set!.delete(fn);
    };
  });
  const emit = (event: string, payload: unknown) => {
    for (const fn of listeners.get(event) ?? []) {
      fn(payload);
    }
  };
  return { ctx: { on } as unknown as Context, emit };
}

function createFakeTasks() {
  return {
    startTask: vi.fn(() => 'task-1'),
    updateTask: vi.fn(),
    completeTask: vi.fn(),
    failTask: vi.fn(),
    cancelTask: vi.fn(),
  } as unknown as TaskService;
}

describe('projectBackgroundSync', () => {
  it('filters thumbnail prewarm candidates and ignores .filelane contents', () => {
    const img: IndexedEntrySummary = {
      id: '1',
      name: 'poster.png',
      path: 'D:\\Proj\\平面设计\\poster.png',
      kind: 'image',
      size: 1024,
      mtimeMs: 1,
      mimeType: 'image/png',
    };
    const psd: IndexedEntrySummary = {
      id: '2',
      name: 'main.psd',
      path: 'D:\\Proj\\制作\\main.psd',
      kind: 'file',
      size: 4096,
      mtimeMs: 1,
      mimeType: null,
    };
    const internalThumb: IndexedEntrySummary = {
      id: '3',
      name: 'poster.png.abc12345.lod1.png',
      path: 'D:\\Proj\\.filelane\\thumbnails\\平面设计\\poster.png.abc12345.lod1.png',
      kind: 'image',
      size: 512,
      mtimeMs: 1,
      mimeType: 'image/png',
    };
    const dir: IndexedEntrySummary = {
      id: '4',
      name: '制作',
      path: 'D:\\Proj\\制作',
      kind: 'folder',
      size: 0,
      mtimeMs: 1,
      mimeType: null,
    };

    expect(isThumbPrewarmCandidate(img)).toBe(true);
    expect(isThumbPrewarmCandidate(psd)).toBe(true);
    expect(isThumbPrewarmCandidate(internalThumb)).toBe(false);
    expect(isThumbPrewarmCandidate(dir)).toBe(false);
  });

  it('keeps indexing without prewarming and sends only enabled exclusions', async () => {
    vi.useFakeTimers();
    const { ctx, emit } = createFakeCtx();
    const invoke = vi.fn(async () => ({ taskId: 'test' }));
    indexBuild.change(true);
    prewarmThumbs.change(false);
    const dispose = startProjectBackgroundSync({
      ctx,
      tasks: createFakeTasks(),
      bridge: { invoke } as unknown as BridgeService,
      rootPath: 'D:/Work',
      projectName: 'Work',
      idleDelayMs: 10,
    });
    try {
      await vi.advanceTimersByTimeAsync(15);
      expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.FS_SCAN_DIRECTORY, {
        rootPath: 'D:/Work',
        excludedDirs: ['dist', 'build', 'target'],
      });
      emit('fs:chunk-ready', {
        rootPath: 'D:/Work',
        taskId: 'test',
        entries: [
          {
            id: 'a',
            name: 'a.png',
            kind: 'image',
            path: 'D:/Work/a.png',
            size: 100,
            mtimeMs: 10,
            mimeType: 'image/png',
          },
        ],
      });
      expect(invoke).not.toHaveBeenCalledWith(IPC_COMMANDS.THUMB_REQUEST_BATCH, expect.anything());
    } finally {
      dispose();
      vi.useRealTimers();
      indexBuild.reset();
      prewarmThumbs.reset();
    }
  });

  it('watches directory, prewarms thumbnails in background, and reacts to live changes', async () => {
    vi.useFakeTimers();
    const { ctx, emit } = createFakeCtx();
    const tasks = createFakeTasks();
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === IPC_COMMANDS.FS_SCAN_DIRECTORY) {
        return { taskId: 'scan-1', rootPath: 'D:\\Proj' };
      }
      return {};
    });
    const bridge = { invoke } as unknown as BridgeService;

    const dispose = startProjectBackgroundSync({
      ctx,
      bridge,
      tasks,
      rootPath: 'D:\\Proj',
      projectName: '测试项目',
      prewarm: true,
      idleDelayMs: 100,
    });

    // Starts real-time watcher immediately.
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.FS_WATCH_DIRECTORY, {
      rootPath: 'D:\\Proj',
    });

    // Idle prewarm scan waits for delay so canvas viewport thumbs run first.
    expect(invoke).not.toHaveBeenCalledWith(IPC_COMMANDS.FS_SCAN_DIRECTORY, expect.anything());
    await vi.advanceTimersByTimeAsync(120);
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.FS_SCAN_DIRECTORY, {
      rootPath: 'D:\\Proj',
    });

    // Chunk ready queues background batch without generation (low priority).
    emit('fs:chunk-ready', {
      taskId: 'scan-1',
      rootPath: 'D:\\Proj',
      totalIndexed: 1,
      windowTruncated: false,
      entries: [
        {
          id: 'img-1',
          name: 'hero.jpg',
          path: 'D:\\Proj\\平面设计\\hero.jpg',
          kind: 'image',
          size: 2048,
          mtimeMs: 10,
          mimeType: 'image/jpeg',
        },
      ],
    });
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.THUMB_REQUEST_BATCH, {
      items: [
        {
          id: 'img-1',
          sourcePath: 'D:\\Proj\\平面设计\\hero.jpg',
          archiveSource: null,
          mtimeMs: 10,
          targetLod: 'lod1',
        },
      ],
      silent: true,
    });

    // Scan complete marks task done.
    emit('fs:scan-complete', {
      taskId: 'scan-1',
      rootPath: 'D:\\Proj',
      totalIndexed: 1,
      emittedCount: 1,
      elapsedMs: 50,
      cancelled: false,
    });
    expect(tasks.completeTask).toHaveBeenCalled();

    // Live file creation triggers incremental thumbnail extraction.
    emit('fs:items-changed', {
      rootPath: 'D:\\Proj',
      rescanRequired: false,
      changes: [
        {
          kind: 'created',
          path: 'D:\\Proj\\制作\\new.psd',
          entry: {
            id: 'psd-2',
            name: 'new.psd',
            path: 'D:\\Proj\\制作\\new.psd',
            kind: 'file',
            size: 8192,
            mtimeMs: 20,
            mimeType: null,
          },
        },
      ],
    });
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.THUMB_REQUEST_BATCH, {
      items: [
        {
          id: 'psd-2',
          sourcePath: 'D:\\Proj\\制作\\new.psd',
          archiveSource: null,
          mtimeMs: 20,
          targetLod: 'lod1',
        },
      ],
      silent: true,
    });

    // Dispose unwatches directory.
    dispose();
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.FS_UNWATCH_DIRECTORY, {
      rootPath: 'D:\\Proj',
    });
    vi.useRealTimers();
  });

  it('never spawns file nodes or duplicate root folders during project thumbnail prewarm and watcher events', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featurePhotowallPlugin);
    await kernel.boot({ loadConfig: false });

    try {
      const project = makeProjectRecord('D:\\Proj', '测试项目');
      const initialDoc = createProjectRootDocument(project, kernel.state.getState().viewport);
      kernel.state.loadWorkspaceDocument(initialDoc);
      expect(kernel.state.getState().items.size).toBe(1);
      const rootId = initialDoc.items[0]!.id;

      // Simulate background thumbnail prewarm scan emitting many files.
      kernel.ctx.emit('fs:chunk-ready', {
        taskId: 'scan-bg-1',
        rootPath: 'D:\\Proj',
        totalIndexed: 120,
        windowTruncated: false,
        entries: [
          {
            id: 'file-1',
            name: 'a.png',
            path: 'D:\\Proj\\a.png',
            kind: 'image',
            size: 1024,
            mtimeMs: 100,
            mimeType: 'image/png',
          },
          {
            id: 'file-2',
            name: 'b.psd',
            path: 'D:\\Proj\\sub\\b.psd',
            kind: 'file',
            size: 2048,
            mtimeMs: 200,
            mimeType: null,
          },
        ],
      });
      kernel.ctx.emit('fs:scan-complete', {
        taskId: 'scan-bg-1',
        rootPath: 'D:\\Proj',
        totalIndexed: 120,
        emittedCount: 2,
        elapsedMs: 30,
        cancelled: false,
      });

      // Simulate watcher notifications for generated thumbnails under .filelane and regular files.
      kernel.ctx.emit('fs:items-changed', {
        rootPath: 'D:\\Proj',
        rescanRequired: false,
        changes: [
          {
            kind: 'created',
            path: 'D:\\Proj\\.filelane\\thumbnails\\a.png.12345678.lod1.png',
            entry: {
              id: 'thumb-1',
              name: 'a.png.12345678.lod1.png',
              path: 'D:\\Proj\\.filelane\\thumbnails\\a.png.12345678.lod1.png',
              kind: 'image',
              size: 512,
              mtimeMs: 300,
              mimeType: 'image/png',
            },
          },
          {
            kind: 'modified',
            path: 'D:\\Proj\\a.png',
            entry: {
              id: 'file-1',
              name: 'a.png',
              path: 'D:\\Proj\\a.png',
              kind: 'image',
              size: 1024,
              mtimeMs: 301,
              mimeType: 'image/png',
            },
          },
        ],
      });
      kernel.state.flush();

      // Canvas MUST still contain ONLY the single project root folder node.
      const items = kernel.state.getState().items;
      expect(items.size).toBe(1);
      expect(items.has(rootId)).toBe(true);
      expect(items.get(rootId)?.metadata.indexedCount).toBe(120);
      expect(kernel.state.getHistoryState().canUndo).toBe(false);
    } finally {
      await kernel.dispose();
    }
  });

  it('strips polluted .filelane thumbnail nodes when loading a saved project document', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    try {
      const project = makeProjectRecord('D:\\Proj', '旧项目');
      const doc = createProjectRootDocument(project, kernel.state.getState().viewport);
      doc.items.push({
        id: 'polluted-thumb-1',
        kind: 'image',
        title: 'poster.png.12345678.lod1.png',
        sourcePath: 'D:\\Proj\\.filelane\\thumbnails\\poster.png.12345678.lod1.png',
        archiveSource: null,
        mimeType: 'image/png',
        position: { x: 0, y: 0 },
        size: { width: 200, height: 160 },
        rotation: 0,
        zIndex: 1,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {},
      });

      doc.items.push({
        id: 'stale-thumb-image',
        kind: 'image',
        title: '01.png',
        sourcePath: 'D:\\Proj\\01.png',
        archiveSource: null,
        mimeType: 'image/png',
        position: { x: 100, y: 100 },
        size: { width: 200, height: 160 },
        rotation: 0,
        zIndex: 2,
        parentGroupId: null,
        displayUrl:
          'http://asset.localhost/D%3A%5CProj%5C.filelane%5Cthumbnails%5C01.png.f55f41ed.original.png',
        loadedLod: 'original',
        metadata: {},
      });

      kernel.state.loadWorkspaceDocument(doc);
      const items = kernel.state.getState().items;
      expect(items.size).toBe(2);
      expect(items.has('polluted-thumb-1')).toBe(false);
      expect(items.get('stale-thumb-image')?.displayUrl).toBeNull();
      expect(items.get('stale-thumb-image')?.loadedLod).toBe('lod0');
    } finally {
      await kernel.dispose();
    }
  });
});
