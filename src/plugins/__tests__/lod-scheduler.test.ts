import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { featureFolderContainerPlugin } from '@plugins/feature-folder-container';
import { LodLruPool, featureLodSchedulerPlugin } from '@plugins/feature-lod-scheduler';
import type { CanvasItem, LODLevel, ThumbTaskDescriptor } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';

interface PriorityCall {
  generation: number;
  items: ThumbTaskDescriptor[];
}

function createGridItems(cols: number, rows: number, stepX: number, stepY: number): CanvasItem[] {
  const items: CanvasItem[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const index = row * cols + col;
      items.push({
        id: `img-${index}`,
        kind: 'image',
        title: `img-${index}.jpg`,
        sourcePath: `/library/img-${index}.jpg`,
        archiveSource: null,
        mimeType: 'image/jpeg',
        position: { x: col * stepX, y: row * stepY },
        size: { width: 100, height: 100 },
        rotation: 0,
        zIndex: 0,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { mtimeMs: 1700000000000 + index },
      });
    }
  }
  return items;
}

describe('feature-lod-scheduler', () => {
  let activeKernel: FrontendKernel | null = null;

  afterEach(() => {
    vi.useRealTimers();
    activeKernel?.dispose();
    activeKernel = null;
  });

  it('requests only newly visible nodes across 10,000 items without cancelling pending nodes', async () => {
    vi.useFakeTimers();

    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureLodSchedulerPlugin);

    const priorityCalls: PriorityCall[] = [];
    kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, (req) => {
      priorityCalls.push({
        generation: req.generation,
        items: req.items,
      });
      return { accepted: req.items.length, generation: req.generation };
    });

    await kernel.boot({ loadConfig: false });

    // 100 x 100 = 10,000 items spanning 0..20000 x 0..20000
    const items = createGridItems(100, 100, 200, 200);
    kernel.state.enqueueUpserts(items);
    kernel.state.flush();

    expect(kernel.state.getState().items.size).toBe(10_000);

    // Emit first viewport: small window covering cols 0..3 (x: 0, 200, 400, 600) x rows 0..3 (y: 0, 200, 400, 600)
    kernel.ctx.emit('viewport:changed', {
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 600,
        height: 600,
        bounds: { minX: 0, minY: 0, maxX: 600, maxY: 600 },
      },
    });
    vi.advanceTimersByTime(60);

    expect(priorityCalls).toHaveLength(1);
    const firstCall = priorityCalls[0];
    expect(firstCall.generation).toBe(1);
    expect(firstCall.items.length).toBeGreaterThan(0);
    expect(firstCall.items.length).toBeLessThan(100);

    // Verify every dispatched item actually intersects [0, 0, 600, 600]
    const itemsMap = kernel.state.getState().items;
    for (const task of firstCall.items) {
      const item = itemsMap.get(task.id);
      expect(item).toBeDefined();
      if (item) {
        const right = item.position.x + item.size.width;
        const bottom = item.position.y + item.size.height;
        expect(right).toBeGreaterThanOrEqual(0);
        expect(bottom).toBeGreaterThanOrEqual(0);
        expect(item.position.x).toBeLessThanOrEqual(600);
        expect(item.position.y).toBeLessThanOrEqual(600);
      }
    }

    // Emit a second viewport change immediately and advance past throttle window
    kernel.ctx.emit('viewport:changed', {
      viewport: {
        x: 400,
        y: 400,
        zoom: 1.5,
        width: 600,
        height: 600,
        bounds: { minX: 400, minY: 400, maxX: 1000, maxY: 1000 },
      },
    });
    vi.advanceTimersByTime(60);

    expect(priorityCalls).toHaveLength(2);
    const secondCall = priorityCalls[1];
    expect(secondCall.generation).toBe(firstCall.generation);
    expect(secondCall.items.length).toBeGreaterThan(0);
    expect(secondCall.items.length).toBeLessThan(100);
    const firstIds = new Set(firstCall.items.map((item) => item.id));
    expect(secondCall.items.some((item) => firstIds.has(item.id))).toBe(false);
    expect(firstCall.items.every((item) => item.targetLod === 'lod1')).toBe(true);
    const zoomTo = (zoom: number) => {
      kernel.ctx.emit('viewport:changed', {
        viewport: {
          x: 400,
          y: 400,
          zoom,
          width: 600,
          height: 600,
          bounds: { minX: 400, minY: 400, maxX: 1000, maxY: 1000 },
        },
      });
      vi.advanceTimersByTime(60);
    };
    zoomTo(2);
    zoomTo(2.01);
    expect(priorityCalls).toHaveLength(2);
    kernel.ctx.emit('thumb:batch-ready', {
      generation: firstCall.generation,
      items: priorityCalls.flatMap((call) =>
        call.items.map(({ id }) => ({
          id,
          lodLevel: 'lod1' as const,
          cachePath: '',
          assetUrl: 'blob:thumb',
        })),
      ),
    });
    kernel.state.flush();
    zoomTo(2.1);
    expect(priorityCalls).toHaveLength(2);
    expect(kernel.tasks.getSnapshot().filter((task) => task.category === 'thumbnail')).toEqual([]);
  });

  it('selects by node pixels, isolates folder previews and reuses all tiers after zoom reversals', async () => {
    vi.useFakeTimers();
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureLodSchedulerPlugin);
    const calls: PriorityCall[] = [];
    kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, (req) => {
      calls.push(req);
      return { accepted: req.items.length, generation: req.generation };
    });
    await kernel.boot({ loadConfig: false });
    const items = createGridItems(4, 1, 20, 20);
    items[0]!.size = { width: 400, height: 200 };
    items[2]!.kind = 'folder';
    items[2]!.metadata = { collapsed: false };
    items[3]!.parentGroupId = items[2]!.id;
    items[3]!.size = { width: 3000, height: 2000 };
    kernel.state.enqueueUpserts(items);
    kernel.state.flush();
    const view = (zoom: number, minX = 0) => {
      kernel.ctx.emit('viewport:changed', {
        viewport: {
          x: 0,
          y: 0,
          zoom,
          width: 600,
          height: 600,
          bounds: { minX, minY: 0, maxX: 600, maxY: 600 },
        },
      });
      vi.advanceTimersByTime(60);
      kernel.state.flush();
    };
    const resolve = (index: number) => {
      const call = calls[index]!;
      kernel.ctx.emit('thumb:batch-ready', {
        generation: call.generation,
        items: call.items.map(({ id, targetLod }) => ({
          id,
          lodLevel: targetLod,
          cachePath: '',
          assetUrl: 'asset://' + id + targetLod,
        })),
      });
      kernel.state.flush();
    };
    const shown = () => kernel.state.getState().items.get('img-0')?.displayUrl;
    view(0.5);
    expect(calls[0]!.items).toHaveLength(3);
    expect(calls[0]!.items.every((t) => t.targetLod === 'lod1')).toBe(true);
    resolve(0);
    view(1);
    expect(calls[1]!.items).toMatchObject([{ id: 'img-0', targetLod: 'lod2' }]);
    view(0.95);
    expect(calls).toHaveLength(2);
    view(0.5);
    resolve(1);
    expect(shown()).toBe('asset://img-0lod1');
    view(1);
    expect(shown()).toBe('asset://img-0lod2');
    view(0.95);
    expect(shown()).toBe('asset://img-0lod2');
    view(3.3);
    expect(calls[2]!.items).toMatchObject([{ id: 'img-0', targetLod: 'original' }]);
    resolve(2);
    view(0.5);
    expect(shown()).toBe('asset://img-0lod1');
    view(3.3);
    expect(shown()).toBe('asset://img-0original');
    expect(calls).toHaveLength(3);
    kernel.state.enqueuePatches([{ id: 'img-1', size: { width: 180, height: 90 } }]);
    kernel.state.flush();
    vi.advanceTimersByTime(60);
    expect(calls[3]!.items).toMatchObject([{ id: 'img-1', targetLod: 'lod2' }]);
  });

  it('loads the focused node on pan and reuses its cached detail when returning', async () => {
    vi.useFakeTimers();
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureLodSchedulerPlugin);
    const calls: PriorityCall[] = [];
    kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, (req) => {
      calls.push(req);
      return { accepted: req.items.length, generation: req.generation };
    });
    await kernel.boot({ loadConfig: false });
    kernel.state.enqueueUpserts(createGridItems(2, 1, 300, 300));
    kernel.state.flush();
    const pan = (x: number, zoom: number) => {
      kernel.ctx.emit('viewport:changed', {
        viewport: {
          x: -x * zoom,
          y: 0,
          zoom,
          width: 500,
          height: 500,
          bounds: { minX: x, minY: 0, maxX: x + 500 / zoom, maxY: 500 / zoom },
        },
      });
      vi.advanceTimersByTime(60);
      kernel.state.flush();
    };
    const finish = (index: number) => {
      const call = calls[index]!;
      kernel.ctx.emit('thumb:batch-ready', {
        generation: call.generation,
        items: call.items.map(({ id, targetLod }) => ({
          id,
          lodLevel: targetLod,
          cachePath: '',
          assetUrl: 'asset://' + id + targetLod,
        })),
      });
      kernel.state.flush();
    };
    pan(0, 1);
    finish(0);
    pan(0, 5);
    expect(calls[1]!.items).toMatchObject([{ id: 'img-0', targetLod: 'lod2' }]);
    finish(1);
    pan(300, 5);
    expect(calls[2]!.items).toMatchObject([{ id: 'img-1', targetLod: 'lod2' }]);
    finish(2);
    pan(0, 1);
    expect(kernel.state.getState().items.get('img-0')?.loadedLod).toBe('lod1');
    expect(kernel.state.getState().items.get('img-1')?.loadedLod).toBe('lod1');
    pan(0, 5);
    expect(kernel.state.getState().items.get('img-0')?.loadedLod).toBe('lod2');
    expect(calls).toHaveLength(3);
  });

  it('evicts the oldest entry from LodLruPool when exceeding max capacity and downgrades it to lod0', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    const seeded = createGridItems(4, 1, 200, 200);
    kernel.state.enqueueUpserts(seeded);
    kernel.state.flush();

    kernel.state.enqueuePatches(
      seeded.map((item) => ({
        id: item.id,
        loadedLod: 'lod2' as LODLevel,
        displayUrl: `asset://${item.id}-lod2.webp`,
      })),
    );
    kernel.state.flush();

    const evicted: Array<{ id: string; lod: LODLevel }> = [];
    const pool = new LodLruPool(3, (id, lod) => {
      evicted.push({ id, lod });
      kernel.state.enqueuePatches([{ id, loadedLod: 'lod0' }]);
    });

    pool.record('img-0', 'lod2', 'asset://img-0-lod2.webp');
    pool.record('img-1', 'lod2', 'asset://img-1-lod2.webp');
    pool.record('img-2', 'lod2', 'asset://img-2-lod2.webp');
    expect(evicted).toEqual([]);
    expect(pool.size()).toBe(3);

    // Adding the 4th item evicts img-0
    pool.record('img-3', 'lod2', 'asset://img-3-lod2.webp');
    kernel.state.flush();

    expect(pool.size()).toBe(3);
    expect(evicted).toEqual([{ id: 'img-0', lod: 'lod2' }]);
    expect(pool.get('img-0')).toBeUndefined();
    expect(kernel.state.getState().items.get('img-0')?.loadedLod).toBe('lod0');
    expect(kernel.state.getState().items.get('img-1')?.loadedLod).toBe('lod2');
    expect(kernel.state.getState().items.get('img-2')?.loadedLod).toBe('lod2');
    expect(kernel.state.getState().items.get('img-3')?.loadedLod).toBe('lod2');
  });

  it('skips hidden collapsed children and svg images, and keeps thumb updates out of undo history', async () => {
    vi.useFakeTimers();

    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureFolderContainerPlugin);
    kernel.registerPlugin(featureLodSchedulerPlugin);

    const priorityCalls: PriorityCall[] = [];
    kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, (req) => {
      priorityCalls.push({ generation: req.generation, items: req.items });
      return { accepted: req.items.length, generation: req.generation };
    });

    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({
      upserts: [
        {
          id: 'folder-1',
          kind: 'folder',
          title: 'Collapsed',
          sourcePath: '/collapsed',
          archiveSource: null,
          mimeType: null,
          position: { x: 0, y: 0 },
          size: { width: 200, height: 150 },
          rotation: 0,
          zIndex: 0,
          parentGroupId: null,
          displayUrl: null,
          loadedLod: 'lod0',
          metadata: { collapsed: true },
        },
        {
          id: 'hidden-img',
          kind: 'image',
          title: 'hidden.png',
          sourcePath: '/collapsed/hidden.png',
          archiveSource: null,
          mimeType: 'image/png',
          position: { x: 20, y: 20 },
          size: { width: 100, height: 100 },
          rotation: 0,
          zIndex: 1,
          parentGroupId: 'folder-1',
          displayUrl: null,
          loadedLod: 'lod0',
          metadata: {},
        },
        {
          id: 'svg-img',
          kind: 'image',
          title: 'icon.svg',
          sourcePath: '/icon.svg',
          archiveSource: null,
          mimeType: 'image/svg+xml',
          position: { x: 220, y: 20 },
          size: { width: 100, height: 100 },
          rotation: 0,
          zIndex: 1,
          parentGroupId: null,
          displayUrl: null,
          loadedLod: 'lod0',
          metadata: {},
        },
        {
          id: 'visible-png',
          kind: 'image',
          title: 'visible.png',
          sourcePath: '/visible.png',
          archiveSource: null,
          mimeType: 'image/png',
          position: { x: 340, y: 20 },
          size: { width: 100, height: 100 },
          rotation: 0,
          zIndex: 1,
          parentGroupId: null,
          displayUrl: null,
          loadedLod: 'lod0',
          metadata: {},
        },
      ],
    });

    const historyBefore = kernel.state.getHistoryState().pastCount;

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
    expect(priorityCalls[0]?.items.map((item) => item.id)).toEqual(['visible-png']);

    // Thumb batch updates are transient and must not pollute undo history.
    kernel.ctx.emit('thumb:batch-ready', {
      generation: 1,
      items: [
        { id: 'visible-png', lodLevel: 'lod1', cachePath: '', assetUrl: 'blob:thumb-1' },
        { id: 'lazy-only-id', lodLevel: 'lod1', cachePath: '', assetUrl: 'blob:lazy-1' },
      ],
    });
    kernel.state.flush();

    expect(kernel.state.getState().items.get('visible-png')?.displayUrl).toBe('blob:thumb-1');
    expect(kernel.state.getHistoryState().pastCount).toBe(historyBefore);
  });

  it('recovers when backend rejects a stale generation after frontend reload', async () => {
    vi.useFakeTimers();

    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureLodSchedulerPlugin);

    // Simulate a Rust PriorityThumbQueue whose monotonic generation is already at 25 from before reload.
    let backendGeneration = 25;
    const calls: PriorityCall[] = [];
    kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, (req) => {
      calls.push({ generation: req.generation, items: req.items });
      if (req.generation < backendGeneration) {
        return { accepted: 0, generation: req.generation };
      }
      backendGeneration = req.generation;
      return { accepted: req.items.length, generation: req.generation };
    });

    await kernel.boot({ loadConfig: false });

    const items = createGridItems(1, 1, 200, 200);
    kernel.state.enqueueUpserts(items);
    kernel.state.flush();

    kernel.ctx.emit('viewport:changed', {
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 600,
        height: 600,
        bounds: { minX: 0, minY: 0, maxX: 600, maxY: 600 },
      },
    });
    await vi.advanceTimersByTimeAsync(60);
    await vi.advanceTimersByTimeAsync(60);

    expect(calls).toHaveLength(2);
    expect(calls[0]!.generation).toBe(1);
    expect(calls[1]!.generation).toBeGreaterThan(25);

    kernel.ctx.emit('thumb:batch-ready', {
      generation: calls[1]!.generation,
      items: [{ id: 'img-0', lodLevel: 'lod1', cachePath: '', assetUrl: 'asset://recovered' }],
    });
    kernel.state.flush();

    expect(kernel.state.getState().items.get('img-0')?.displayUrl).toBe('asset://recovered');
  });

  it('clears pending state and re-requests thumbnails when loadWorkspaceDocument reloads a project', async () => {
    vi.useFakeTimers();

    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureLodSchedulerPlugin);

    const calls: PriorityCall[] = [];
    kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_SET_PRIORITY_VIEWPORT, (req) => {
      calls.push({ generation: req.generation, items: req.items });
      return { accepted: req.items.length, generation: req.generation };
    });

    await kernel.boot({ loadConfig: false });

    const viewport = {
      x: 0,
      y: 0,
      zoom: 1,
      width: 600,
      height: 600,
      bounds: { minX: 0, minY: 0, maxX: 600, maxY: 600 },
    };
    const refItem: CanvasItem = {
      ...createGridItems(1, 1, 200, 200)[0]!,
      id: 'ref-img-0',
      displayUrl: 'http://asset.localhost/proj/.filelane/thumbnails/img-0.lod1.png',
      loadedLod: 'lod1',
    };

    // Initial load puts ref-img-0 into pending (backend has not replied yet).
    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: 'Demo',
      rootPath: '/proj',
      viewport,
      items: [refItem],
      relations: [],
      savedAt: new Date().toISOString(),
    });
    vi.advanceTimersByTime(60);
    expect(calls).toHaveLength(1);

    // Reloading the same document must clear previous pending state and request immediately.
    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: 'Demo',
      rootPath: '/proj',
      viewport,
      items: [refItem],
      relations: [],
      savedAt: new Date().toISOString(),
    });
    vi.advanceTimersByTime(60);
    expect(calls).toHaveLength(2);

    kernel.ctx.emit('thumb:batch-ready', {
      generation: calls[1]!.generation,
      items: [{ id: 'ref-img-0', lodLevel: 'lod1', cachePath: '', assetUrl: 'asset://reloaded' }],
    });
    kernel.state.flush();

    expect(kernel.state.getState().items.get('ref-img-0')?.displayUrl).toBe('asset://reloaded');
  });
});
