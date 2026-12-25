import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import {
  LodLruPool,
  featureLodSchedulerPlugin,
} from '@plugins/feature-lod-scheduler';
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

  it('dispatches only viewport-visible items with monotonically increasing generation across 10,000 items', async () => {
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
    expect(secondCall.generation).toBeGreaterThan(firstCall.generation);
    expect(secondCall.items.length).toBeGreaterThan(0);
    expect(secondCall.items.length).toBeLessThan(100);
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
});
