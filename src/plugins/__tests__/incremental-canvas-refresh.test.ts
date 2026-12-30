import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { featureLodSchedulerPlugin } from '../feature-lod-scheduler';
import { createLazyThumbStore } from '../workspace-reactflow/components/workspaceHelpers';
import {
  applyIncrementalFolderChanges,
  mergePreservingEntries,
} from '../workspace-reactflow/logic/folderIncremental';

const kernels = new Set<FrontendKernel>();

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const k of kernels) {
    k.dispose();
  }
  kernels.clear();
});

function makeEntry(overrides: Partial<IndexedEntrySummary> = {}): IndexedEntrySummary {
  return {
    id: 'entry-1',
    name: 'poster.psd',
    path: 'D:/Proj/Design/poster.psd',
    kind: 'image',
    size: 1024,
    mtimeMs: 1000,
    mimeType: 'image/vnd.adobe.photoshop',
    ...overrides,
  };
}

describe('incremental canvas refresh', () => {
  it('LazyThumbStore invalidates only modified files, keeps previous url until ready, and propagates by path', () => {
    const store = createLazyThumbStore();
    const a = makeEntry({ id: 'id-a', name: 'a.psd', path: 'D:/Proj/a.psd', mtimeMs: 1000 });
    const b = makeEntry({ id: 'id-b', name: 'b.png', path: 'D:/Proj/b.png', mtimeMs: 1000 });

    expect(store.filterUnrequested([a, b])).toHaveLength(2);
    store.ingest([
      { id: 'id-a', url: 'asset://thumb/a.png?v=1000', lodLevel: 'lod1', sourcePath: a.path, mtimeMs: 1000 },
      { id: 'id-b', url: 'asset://thumb/b.png?v=1000', lodLevel: 'lod1', sourcePath: b.path, mtimeMs: 1000 },
    ]);

    // Unchanged entries are not re-requested.
    expect(store.filterUnrequested([a, b])).toHaveLength(0);

    // Modify only `a.psd` on disk with newer mtime.
    const aUpdated = { ...a, size: 2048, mtimeMs: 2000 };
    const stale = store.invalidateChanges([
      { kind: 'modified', path: a.path, entry: aUpdated },
    ]);

    expect(stale.map((e) => e.id)).toEqual(['id-a']);
    // Previous thumbnail stays visible until fresh decode completes (no blank flash).
    expect(store.getUrl('id-a')).toBe('asset://thumb/a.png?v=1000');
    expect(store.getUrl('id-b')).toBe('asset://thumb/b.png?v=1000');

    // Only modified `a.psd` is queued; untouched `b.png` is skipped.
    const tasks = store.filterUnrequested([aUpdated, b]);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ id: 'id-a', mtimeMs: 2000 });

    // Ingesting new version updates `a.psd` with cache-busted URL.
    store.ingest([
      { id: 'id-a', url: 'asset://thumb/a.png?v=2000', lodLevel: 'lod1', sourcePath: a.path, mtimeMs: 2000 },
    ]);
    expect(store.getUrl('id-a')).toBe('asset://thumb/a.png?v=2000');
    expect(store.getUrl('id-b')).toBe('asset://thumb/b.png?v=1000');
    expect(store.filterUnrequested([aUpdated, b])).toHaveLength(0);
  });

  it('accepts equal- and older-dated replacements without queuing siblings or late superseded work', () => {
    const store = createLazyThumbStore();
    const before = makeEntry();
    store.filterUnrequested([before]);
    const receive = (entry: IndexedEntrySummary, url: string) => store.ingest([{ id: entry.id, sourcePath: entry.path, lodLevel:'lod1', mtimeMs:entry.mtimeMs, url }]);
    receive(before, 'first');
    expect(store.invalidateChanges([{kind:'modified',path:before.path,entry:before}])).toEqual([before]);
    expect(store.filterUnrequested([before])).toHaveLength(1);
    receive(before,'same-time-replacement');
    const older = {...before,mtimeMs:10};
    store.invalidateChanges([{kind:'modified',path:older.path,entry:older}]);
    expect(store.filterUnrequested([older])).toHaveLength(1);
    expect(store.filterUnrequested([older])).toHaveLength(0);
    receive(before,'late-before');
    expect(store.getUrl(before.id)).toBe('same-time-replacement');
    receive(older,'older-date-new-pixels');
    expect(store.getUrl(before.id)).toBe('older-date-new-pixels');
  });

  it('applyIncrementalFolderChanges updates only touched entries and preserves untouched siblings', () => {
    const a = makeEntry({ id: 'a', name: 'a.psd', path: 'D:/Proj/Design/a.psd', mtimeMs: 100 });
    const b = makeEntry({ id: 'b', name: 'b.png', path: 'D:/Proj/Design/b.png', mtimeMs: 100 });

    // Unrelated folder change produces a complete no-op.
    const unrelated = applyIncrementalFolderChanges(
      { entries: [a, b], totalCount: 2, recursiveCount: 2 },
      'D:/Proj/Design',
      false,
      [{ kind: 'modified', path: 'D:/Proj/Other/x.png', entry: makeEntry({ id: 'x', path: 'D:/Proj/Other/x.png' }) }],
    );
    expect(unrelated.changed).toBe(false);
    expect(unrelated.needsSilentReload).toBe(false);

    // Modifying `a.psd` replaces ONLY `a` while preserving `b`'s exact object reference.
    const aNext = { ...a, size: 4096, mtimeMs: 250 };
    const modified = applyIncrementalFolderChanges(
      { entries: [a, b], totalCount: 2, recursiveCount: 2 },
      'D:/Proj/Design',
      false,
      [{ kind: 'modified', path: a.path, entry: aNext }],
    );
    expect(modified.changed).toBe(true);
    expect(modified.needsSilentReload).toBe(false);
    expect(modified.entries[0]?.mtimeMs).toBe(250);
    expect(modified.entries[1]).toBe(b);
    expect(modified.updatedImageEntries).toEqual([aNext]);

    // Adding a new file to a fully loaded directory inserts in sorted order with zero reload.
    const c = makeEntry({ id: 'c', name: 'c.jpg', path: 'D:/Proj/Design/c.jpg', mtimeMs: 300 });
    const added = applyIncrementalFolderChanges(
      { entries: modified.entries, totalCount: 2, recursiveCount: 2 },
      'D:/Proj/Design',
      false,
      [{ kind: 'created', path: c.path, entry: c }],
    );
    expect(added.changed).toBe(true);
    expect(added.needsSilentReload).toBe(false);
    expect(added.entries.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(added.totalCount).toBe(3);

    // Removing `b.png` removes only `b`.
    const removed = applyIncrementalFolderChanges(
      { entries: added.entries, totalCount: 3, recursiveCount: 3 },
      'D:/Proj/Design',
      false,
      [{ kind: 'removed', path: b.path, entry: null }],
    );
    expect(removed.entries.map((e) => e.id)).toEqual(['a', 'c']);
    expect(removed.totalCount).toBe(2);

    // Background merge preserves identical references.
    const merged = mergePreservingEntries([a, b], [{ ...a }, { ...b, mtimeMs: 500 }]);
    expect(merged[0]).toBe(a);
    expect(merged[1]?.mtimeMs).toBe(500);
  });

  it('StateService batches fs changes via steady debounce and skips lazy folder scanRevision churn', async () => {
    vi.useFakeTimers();
    const kernel = new FrontendKernel();
    kernels.add(kernel);
    await kernel.boot({ loadConfig: false });

    const folder: CanvasItem = {
      id: 'folder-1',
      kind: 'folder',
      title: 'Design',
      sourcePath: 'D:/Proj/Design',
      archiveSource: null,
      mimeType: null,
      position: { x: 0, y: 0 },
      size: { width: 400, height: 300 },
      rotation: 0,
      zIndex: 1,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: { lazyDirectory: true, scanRevision: 0 },
    };
    const card: CanvasItem = {
      id: 'card-1',
      kind: 'image',
      title: 'poster.psd',
      sourcePath: 'D:/Proj/Design/poster.psd',
      archiveSource: null,
      mimeType: 'image/vnd.adobe.photoshop',
      position: { x: 500, y: 0 },
      size: { width: 200, height: 200 },
      rotation: 0,
      zIndex: 1,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: { size: 1000, mtimeMs: 100 },
    };
    kernel.state.setWorkspaceMeta('Proj', 'D:/Proj');
    kernel.state.commitGraph({ upserts: [folder, card] });

    const beforeItemsRef = kernel.state.getState().items;

    // Normal in-place modification in folder must NOT flush at 120ms (fastTimer)
    // and must NOT mutate folder.metadata.scanRevision.
    kernel.ctx.emit('fs:items-changed', {
      rootPath: 'D:/Proj',
      rescanRequired: false,
      changes: [
        {
          kind: 'modified',
          path: 'D:/Proj/Design/poster.psd',
          entry: makeEntry({ id: 'card-1', size: 2000, mtimeMs: 200 }),
        },
      ],
    });

    vi.advanceTimersByTime(200);
    expect(kernel.state.getState().items).toBe(beforeItemsRef);

    vi.advanceTimersByTime(600);
    expect(kernel.state.getState().items.get('card-1')?.metadata.mtimeMs).toBe(200);
    expect(kernel.state.getState().items.get('folder-1')?.metadata.scanRevision).toBe(0);

    // Explicit rescanRequired DOES bump scanRevision so lazy folders silently refresh.
    kernel.ctx.emit('fs:items-changed', {
      rootPath: 'D:/Proj',
      rescanRequired: true,
      changes: [],
    });
    vi.advanceTimersByTime(800);
    expect(kernel.state.getState().items.get('folder-1')?.metadata.scanRevision).toBe(1);
  });

  it('featureLodScheduler keeps old displayUrl while regenerating and appends cache-buster version on ready', async () => {
    vi.useFakeTimers();
    const kernel = new FrontendKernel();
    kernels.add(kernel);
    kernel.registerPlugin(featureLodSchedulerPlugin);

    const priorityCalls: Array<{ generation: number; items: Array<{ id: string; mtimeMs: number }> }> = [];
    kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, (req) => {
      priorityCalls.push({
        generation: req.generation,
        items: req.items.map((item) => ({ id: item.id, mtimeMs: item.mtimeMs })),
      });
      return { accepted: req.items.length, generation: req.generation };
    });

    await kernel.boot({ loadConfig: false });

    const img: CanvasItem = {
      id: 'img-1',
      kind: 'image',
      title: 'poster.psd',
      sourcePath: 'D:/Proj/poster.psd',
      archiveSource: null,
      mimeType: 'image/vnd.adobe.photoshop',
      position: { x: 20, y: 20 },
      size: { width: 200, height: 200 },
      rotation: 0,
      zIndex: 1,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: { mtimeMs: 1000 },
    };
    kernel.state.commitGraph({ upserts: [img] });
    kernel.ctx.emit('viewport:changed', {
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 800,
        height: 600,
        bounds: { minX: 0, minY: 0, maxX: 800, maxY: 600 },
      },
    });
    vi.advanceTimersByTime(60);
    expect(priorityCalls).toHaveLength(1);

    kernel.ctx.emit('thumb:batch-ready', {
      generation: priorityCalls[0]!.generation,
      items: [
        {
          id: 'img-1',
          lodLevel: 'lod1',
          cachePath: 'D:/Proj/.filelane/thumbnails/poster.psd.12345678.lod1.png',
          assetUrl: null,
          mtimeMs: 1000,
        },
      ],
    });
    kernel.state.flush();
    expect(kernel.state.getState().items.get('img-1')?.displayUrl).toBe(
      'D:/Proj/.filelane/thumbnails/poster.psd.12345678.lod1.png?v=1000',
    );

    // File is modified on disk -> mtimeMs advances to 2000.
    kernel.state.enqueueTransientPatches([
      { id: 'img-1', metadata: { ...img.metadata, mtimeMs: 2000 } },
    ]);
    kernel.state.flush();
    vi.advanceTimersByTime(60);

    // Old displayUrl remains intact (no blank placeholder flash) while new thumb decodes.
    expect(kernel.state.getState().items.get('img-1')?.displayUrl).toBe(
      'D:/Proj/.filelane/thumbnails/poster.psd.12345678.lod1.png?v=1000',
    );
    expect(priorityCalls).toHaveLength(2);
    expect(priorityCalls[1]!.items).toEqual([{ id: 'img-1', mtimeMs: 2000 }]);

    // Fresh thumbnail arrives with same disk path but newer mtimeMs -> cache-busted URL updates.
    kernel.ctx.emit('thumb:batch-ready', {
      generation: priorityCalls[1]!.generation,
      items: [
        {
          id: 'img-1',
          lodLevel: 'lod1',
          cachePath: 'D:/Proj/.filelane/thumbnails/poster.psd.12345678.lod1.png',
          assetUrl: null,
          mtimeMs: 2000,
        },
      ],
    });
    kernel.state.flush();
    expect(kernel.state.getState().items.get('img-1')?.displayUrl).toBe(
      'D:/Proj/.filelane/thumbnails/poster.psd.12345678.lod1.png?v=2000',
    );

    // A watcher event for the same path must invalidate earlier displayUrl even when
    // no CanvasItem metadata changed. Keep the previous picture while decoding.
    kernel.ctx.emit('fs:items-changed', { rootPath:'D:/Proj', rescanRequired:false,
      changes:[{kind:'modified', path:img.sourcePath!.toUpperCase().replaceAll('/',String.fromCharCode(92)), entry:null}] });
    vi.advanceTimersByTime(60);
    expect(priorityCalls).toHaveLength(3);
    expect(priorityCalls[2]!.items).toEqual([{id:'img-1',mtimeMs:2000}]);
    kernel.ctx.emit('thumb:batch-ready',{generation:priorityCalls[2]!.generation,items:[{
      id:'img-1',lodLevel:'lod1',cachePath:'/mirrored.png',assetUrl:null,mtimeMs:2000,cacheVersion:'exact-native-revision',
    }]});
    kernel.state.flush();
    expect(kernel.state.getState().items.get('img-1')?.displayUrl).toBe('/mirrored.png?v=exact-native-revision');
  });
});
