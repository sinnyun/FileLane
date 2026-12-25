import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import {
  AUTO_LAYOUT_ALGORITHMS,
  applyAutoLayout,
  computeElkLayout,
  featureAutoLayoutPlugin,
  getAutoLayoutController,
} from '@plugins/feature-auto-layout';
import type { AutoLayoutAlgorithm } from '@plugins/feature-auto-layout';
import type { CanvasItem, CanvasItemKind, CanvasRelation, CanvasRelationKind } from '@shared/domain';

function makeItem(
  id: string,
  position: { x: number; y: number },
  size: { width: number; height: number },
  overrides: Partial<CanvasItem> = {},
): CanvasItem {
  const kind: CanvasItemKind = overrides.kind ?? 'image';
  return {
    id,
    kind,
    title: `${id}.jpg`,
    sourcePath: `/library/${id}.jpg`,
    archiveSource: null,
    mimeType: kind === 'note' ? 'text/markdown' : 'image/jpeg',
    position,
    size,
    rotation: 0,
    zIndex: 0,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
    ...overrides,
  };
}

function makeRelation(
  id: string,
  sourceId: string,
  targetId: string,
  kind: CanvasRelationKind = 'derived',
): CanvasRelation {
  return { id, sourceId, targetId, kind, label: null };
}

function createChainGraph(): { items: CanvasItem[]; relations: CanvasRelation[] } {
  const items = [
    makeItem('n1', { x: 0, y: 0 }, { width: 180, height: 120 }),
    makeItem('n2', { x: 0, y: 0 }, { width: 200, height: 140 }, { kind: 'note' }),
    makeItem('n3', { x: 0, y: 0 }, { width: 160, height: 100 }),
  ];
  const relations = [
    makeRelation('r1', 'n1', 'n2', 'derived'),
    makeRelation('r2', 'n2', 'n3', 'link'),
  ];
  return { items, relations };
}

function boxesOverlap(a: CanvasItem, b: CanvasItem): boolean {
  const aLeft = a.position.x;
  const aTop = a.position.y;
  const aRight = aLeft + a.size.width;
  const aBottom = aTop + a.size.height;
  const bLeft = b.position.x;
  const bTop = b.position.y;
  const bRight = bLeft + b.size.width;
  const bBottom = bTop + b.size.height;
  return aLeft < bRight && bLeft < aRight && aTop < bBottom && bTop < aBottom;
}

describe('feature-auto-layout', () => {
  let activeKernel: FrontendKernel | null = null;

  afterEach(() => {
    activeKernel?.dispose();
    activeKernel = null;
  });

  async function bootKernelWithGraph(): Promise<FrontendKernel> {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureAutoLayoutPlugin);
    await kernel.boot({ loadConfig: false });
    const { items, relations } = createChainGraph();
    kernel.state.commitGraph({ upserts: items, relations: new Map(relations.map((r) => [r.id, r])) });
    kernel.state.clearHistory();
    return kernel;
  }

  it('layered LR orders a 3-node chain left to right without overlap', async () => {
    const kernel = await bootKernelWithGraph();
    const result = await applyAutoLayout(kernel.ctx, { algorithm: 'layered', direction: 'LR' });
    expect(result.algorithm).toBe('layered');
    expect(result.patches).toHaveLength(3);

    const state = kernel.state.getState();
    const n1 = state.items.get('n1');
    const n2 = state.items.get('n2');
    const n3 = state.items.get('n3');
    expect(n1 && n2 && n3).toBeTruthy();
    if (!n1 || !n2 || !n3) return;

    expect(n1.position.x).toBeLessThan(n2.position.x);
    expect(n2.position.x).toBeLessThan(n3.position.x);
    expect(n1.position.x + n1.size.width).toBeLessThanOrEqual(n2.position.x);
    expect(n2.position.x + n2.size.width).toBeLessThanOrEqual(n3.position.x);
    expect(boxesOverlap(n1, n2)).toBe(false);
    expect(boxesOverlap(n2, n3)).toBe(false);
    expect(boxesOverlap(n1, n3)).toBe(false);
  });

  it('emits intent:fit-view once after applying a layout', async () => {
    const kernel = await bootKernelWithGraph();
    const fitCalls: Array<{ padding?: number }> = [];
    kernel.ctx.on('intent:fit-view', (payload) => {
      fitCalls.push(payload);
    });
    await applyAutoLayout(kernel.ctx, { algorithm: 'layered', direction: 'LR' });
    expect(fitCalls).toHaveLength(1);
    expect(fitCalls[0]?.padding).toBe(0.2);
  });

  it('undo restores original positions in a single step', async () => {
    const kernel = await bootKernelWithGraph();
    await applyAutoLayout(kernel.ctx, { algorithm: 'layered', direction: 'LR' });
    const moved = kernel.state.getState().items.get('n1');
    expect(moved?.position.x !== 0 || moved?.position.y !== 0).toBe(true);

    expect(kernel.state.getHistoryState().pastCount).toBe(1);
    expect(kernel.state.undo()).toBe(true);
    const restored = kernel.state.getState().items;
    for (const id of ['n1', 'n2', 'n3']) {
      expect(restored.get(id)?.position).toEqual({ x: 0, y: 0 });
    }
  });

  it('runs every non-elk algorithm producing finite positions and movement', async () => {
    const algorithms: AutoLayoutAlgorithm[] = [
      'tree',
      'force',
      'grid',
      'radial',
      'dagre',
      'd3-tree',
      'entitree',
    ];
    for (const algorithm of algorithms) {
      const kernel = await bootKernelWithGraph();
      const result = await applyAutoLayout(kernel.ctx, { algorithm });
      const state = kernel.state.getState();
      expect(result.patches.length, algorithm).toBe(3);
      let moved = false;
      for (const id of ['n1', 'n2', 'n3']) {
        const item = state.items.get(id);
        expect(item, `${algorithm}:${id}`).toBeDefined();
        if (!item) continue;
        expect(Number.isFinite(item.position.x), `${algorithm}:${id}:x`).toBe(true);
        expect(Number.isFinite(item.position.y), `${algorithm}:${id}:y`).toBe(true);
        expect(Number.isNaN(item.position.x), `${algorithm}:${id}:x`).toBe(false);
        expect(Number.isNaN(item.position.y), `${algorithm}:${id}:y`).toBe(false);
        if (item.position.x !== 0 || item.position.y !== 0) {
          moved = true;
        }
      }
      expect(moved, algorithm).toBe(true);
      kernel.dispose();
      activeKernel = null;
    }
  });

  it('elk lays out nested container children inside the resized group', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureAutoLayoutPlugin);
    await kernel.boot({ loadConfig: false });

    const group = makeItem('group-1', { x: 0, y: 0 }, { width: 400, height: 300 }, { kind: 'group' });
    const child1 = makeItem('child-1', { x: 0, y: 0 }, { width: 160, height: 100 }, { parentGroupId: 'group-1' });
    const child2 = makeItem('child-2', { x: 0, y: 0 }, { width: 140, height: 90 }, { parentGroupId: 'group-1' });
    const outside = makeItem('outside', { x: 0, y: 0 }, { width: 120, height: 80 });
    const relations = [makeRelation('r1', 'child-1', 'child-2', 'derived')];
    kernel.state.commitGraph({
      upserts: [group, child1, child2, outside],
      relations: new Map(relations.map((r) => [r.id, r])),
    });
    kernel.state.clearHistory();

    const result = await applyAutoLayout(kernel.ctx, { algorithm: 'elk', direction: 'LR' });
    expect(result.algorithm).toBe('elk');
    const groupPatch = result.patches.find((p) => p.id === 'group-1');
    expect(groupPatch?.size).toBeDefined();
    expect(groupPatch?.size?.width).toBeGreaterThanOrEqual(100);
    expect(groupPatch?.size?.height).toBeGreaterThanOrEqual(100);

    const state = kernel.state.getState();
    const g = state.items.get('group-1');
    const c1 = state.items.get('child-1');
    const c2 = state.items.get('child-2');
    expect(g && c1 && c2).toBeTruthy();
    if (!g || !c1 || !c2) return;

    expect(c1.position.x).toBeGreaterThanOrEqual(g.position.x);
    expect(c1.position.y).toBeGreaterThanOrEqual(g.position.y);
    expect(c1.position.x + c1.size.width).toBeLessThanOrEqual(g.position.x + g.size.width + 1);
    expect(c1.position.y + c1.size.height).toBeLessThanOrEqual(g.position.y + g.size.height + 1);
    expect(c2.position.x).toBeGreaterThanOrEqual(g.position.x);
    expect(c2.position.y).toBeGreaterThanOrEqual(g.position.y);
    expect(c2.position.x + c2.size.width).toBeLessThanOrEqual(g.position.x + g.size.width + 1);
    expect(c2.position.y + c2.size.height).toBeLessThanOrEqual(g.position.y + g.size.height + 1);
    expect(c1.position.x).toBeLessThan(c2.position.x);
  });

  it('elk direct pure call returns positions and sizes', async () => {
    const group = makeItem('group-1', { x: 0, y: 0 }, { width: 400, height: 300 }, { kind: 'group' });
    const child1 = makeItem('child-1', { x: 0, y: 0 }, { width: 160, height: 100 }, { parentGroupId: 'group-1' });
    const child2 = makeItem('child-2', { x: 0, y: 0 }, { width: 140, height: 90 }, { parentGroupId: 'group-1' });
    const elkResult = await computeElkLayout(
      {
        items: [group, child1, child2],
        relations: [makeRelation('r1', 'child-1', 'child-2', 'derived')],
      },
      { direction: 'TB', nodeGap: 48, rankGap: 96 },
    );
    expect(elkResult.positions.get('group-1')).toBeDefined();
    expect(elkResult.sizes.get('group-1')?.width).toBeGreaterThan(100);
    expect(elkResult.positions.get('child-1')?.y).toBeLessThan(
      elkResult.positions.get('child-2')?.y ?? 0,
    );
  });

  it('restricts layout to selected ids when at least two are provided', async () => {
    const kernel = await bootKernelWithGraph();
    await applyAutoLayout(kernel.ctx, { algorithm: 'layered', direction: 'LR' }, ['n1', 'n2']);
    const result = kernel.state.getState().items;
    expect(result.get('n1')?.position.x).toBeLessThan(result.get('n2')?.position.x ?? 0);
    expect(result.get('n3')?.position).toEqual({ x: 0, y: 0 });
    expect(result.get('n3')?.position.x).toBe(0);
    expect(result.get('n3')?.position.y).toBe(0);
  });

  it('registers toolbar controls and runs via controller', async () => {
    const kernel = await bootKernelWithGraph();
    const toolbar = kernel.ui.getSnapshot().toolbarActions;
    const slot = toolbar.find((action) => action.id === 'auto-layout-controls');
    expect(slot).toBeDefined();
    expect(slot?.label).toBe('Auto Layout');

    const controller = getAutoLayoutController(kernel.ctx);
    expect(controller).toBeDefined();
    controller?.setAlgorithm('grid');
    controller?.setDirection('TB');
    await controller?.runLayout();

    const state = kernel.state.getState();
    const positions = ['n1', 'n2', 'n3'].map((id) => state.items.get(id)?.position);
    expect(positions.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });

  it('exposes all nine algorithms', () => {
    expect(AUTO_LAYOUT_ALGORITHMS).toHaveLength(9);
    expect(new Set(AUTO_LAYOUT_ALGORITHMS).size).toBe(9);
  });
});
