import { describe, it, expect } from 'vitest';
import type { InternalNode } from '@xyflow/react';
import type { CanvasFlowNode } from '../workspace-reactflow/types';
import { buildHybridPlan, eligibleHybrid } from '../workspace-reactflow/components/hybridPlan';

const note = (
  id: string,
  x: number,
  y: number,
  z = 1,
  selected = false,
): InternalNode<CanvasFlowNode> =>
  ({
    id,
    type: 'canvasItem',
    width: 200,
    height: 120,
    position: { x, y },
    selected,
    internals: {
      positionAbsolute: { x, y },
      z,
      userNode: { id },
      handleBounds: { source: [], target: [] },
    },
    measured: { width: 200, height: 120 },
    data: {
      item: {
        id,
        kind: 'note',
        title: 'note ' + id,
        position: { x, y },
        size: { width: 200, height: 120 },
        rotation: 0,
        parentGroupId: null,
        sourcePath: null,
        archiveSource: null,
        metadata: {},
      },
    },
  }) as unknown as InternalNode<CanvasFlowNode>;
describe('opt-in overview plans preserve graph identity and render order', () => {
  it('keeps full graph and mounted active/selected, only filters visible native ids', () => {
    const rows = new Map(
      Array.from({ length: 1000 }, (_, i) => {
        const id = 'n' + i;
        return [id, note(id, i * 250, 0)] as const;
      }),
    );
    expect(eligibleHybrid(rows, 0.05, 0)).toBe(true);
    const ids = Array.from(rows.keys()).slice(0, 50);
    const result = buildHybridPlan(rows, ids, new Set(['n8']));
    expect(result.nativeIds).toEqual(['n8']);
    expect(result.staticEntries).toHaveLength(49);
    expect(rows.size).toBe(1000);
    expect(result.hit(8 * 250 + 40, 60)).toBe('n8');
    expect(result.hit(8 * 250 + 220, 60)).toBeNull();
  });
  it('resolves z/ordinal overlap and retains upper static peers native', () => {
    const entries = [
      note('under', 0, 0, 0),
      note('selected', 10, 5, 1, true),
      note('upper', 20, 0, 2),
      note('same', 30, 0, 2),
      note('elsewhere', 500, 0, 0),
    ];
    const rows = new Map(entries.map((n) => [n.id, n]));
    const result = buildHybridPlan(
      rows,
      entries.map((n) => n.id),
      new Set(),
    );
    expect(result.nativeIds).toEqual(['selected']);
    expect(result.staticEntries.map((n) => n.id)).toEqual(['under', 'upper', 'same', 'elsewhere']);
    expect(result.runs.map((r) => [r.z, r.order, r.entries.map((e) => e.id)])).toEqual([
      [0, 0, ['under']],
      [2, 2, ['upper', 'same']],
      [0, 4, ['elsewhere']],
    ]);
    expect(result.hit(60, 30)).toBe('same');
  });
  it('rejects wired, high zoom, file-associated or hidden graphs', () => {
    const rows = new Map(
      Array.from({ length: 900 }, (_, i) => {
        const id = 'n' + i;
        return [id, note(id, i * 250, 0)] as const;
      }),
    );
    expect(eligibleHybrid(rows, 0.05, 1)).toBe(false);
    expect(eligibleHybrid(rows, 0.13, 0)).toBe(false);
    rows.get('n4')!.data.item.sourcePath = 'C:/example.md';
    expect(eligibleHybrid(rows, 0.05, 0)).toBe(false);
    rows.get('n4')!.data.item.sourcePath = null;
    rows.get('n4')!.hidden = true;
    expect(eligibleHybrid(rows, 0.05, 0)).toBe(false);
  });
});

describe('mixed, edgeless prototype geometry', () => {
  it('keeps a real file native and promotes a visually higher overlapping note', () => {
    const file = note('real-file', 100, 100, 1);
    file.data.item.kind = 'file';
    file.data.item.sourcePath = 'C:/fixture.txt';
    const lower = note('lower', 100, 100, 0);
    const upper = note('upper', 120, 120, 1);
    const remote = note('remote', 800, 600, 1);
    const list = [lower, file, upper, remote],
      rows = new Map(list.map((n) => [n.id, n]));
    const result = buildHybridPlan(
      rows,
      list.map((n) => n.id),
      new Set(),
      true,
    );
    expect(result.nativeIds).toEqual(['real-file', 'upper']);
    expect(result.hit(130, 130)).toBe('upper');
    expect(result.staticEntries.map((e) => e.id)).toEqual(['lower', 'remote']);
    expect(rows.size).toBe(4);
  });
  it('may merge disjoint static runs but never across a real moving native in its own z', () => {
    const file = note('file', 10000, 10000, 1);
    file.data.item.kind = 'file';
    const a = note('a', 0, 0),
      b = note('b', 1000, 0),
      c = note('c', 2000, 0);
    const list = [a, file, b, c],
      rows = new Map(list.map((n) => [n.id, n]));
    const merged = buildHybridPlan(
      rows,
      list.map((n) => n.id),
      new Set(),
      true,
    );
    expect(merged.nativeIds).toEqual(['file']);
    expect(merged.runs).toHaveLength(1);
    const active = buildHybridPlan(
      rows,
      list.map((n) => n.id),
      new Set(['file']),
      true,
    );
    expect(active.runs).toHaveLength(2);
    expect(active.runs.map((r) => r.entries.map((e) => e.id))).toEqual([['a'], ['b', 'c']]);
  });
  it('retains all special nodes in the canonical graph while permitting many simple notes', () => {
    const rows = new Map(
      Array.from({ length: 1000 }, (_, i) => {
        const id = 'n' + i;
        return [id, note(id, i * 250, 0)] as const;
      }),
    );
    rows.get('n4')!.data.item.sourcePath = 'C:/file.md';
    rows.get('n8')!.data.item.metadata = { locked: true };
    expect(eligibleHybrid(rows, 0.05, 0, false)).toBe(false);
    expect(eligibleHybrid(rows, 0.05, 0, true)).toBe(true);
    rows.get('n9')!.data.item.rotation = 20;
    expect(eligibleHybrid(rows, 0.05, 0, true)).toBe(false);
    expect(eligibleHybrid(rows, 0.05, 1, true)).toBe(false);
    expect(rows.size).toBe(1000);
  });
});

it('does not filter XYFlow initial native measurement and native Fit geometry', () => {
  const a = note('measured', 0, 0),
    b = note('pending', 300, 0);
  b.measured = {};
  b.internals.handleBounds = undefined;
  const rows = new Map([
    [a.id, a],
    [b.id, b],
  ]);
  for (const mixed of [false, true]) {
    const plan = buildHybridPlan(rows, ['measured', 'pending'], new Set(), mixed);
    expect(plan.nativeIds).toContain('pending');
    expect(plan.staticEntries.map((e) => e.id)).toEqual(['measured']);
  }
  b.measured = { width: 200, height: 120 };
  b.internals.handleBounds = { source: [], target: [] };
  expect(buildHybridPlan(rows, ['measured', 'pending'], new Set()).nativeIds).toEqual([]);
});
