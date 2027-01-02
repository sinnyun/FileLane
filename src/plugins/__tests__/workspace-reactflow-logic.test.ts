import { describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import {
  EDGE_MARKER_END,
  RELATION_KIND_COLORS,
  RELATION_KIND_EDGE_TYPES,
  buildOrthogonalPath,
  collectObstacleRects,
  computeReparents,
  computeViewportBounds,
  countChildrenByGroup,
  createInsertedNoteItem,
  cycleRelationKind,
  findContainingGroup,
  getPortColor,
  pointsToSvgPath,
  polylineMidpoint,
  readRelationEdgeData,
  relationKindToEdgeType,
  snapDragPositions,
  toFlowEdges,
  toFlowNodes,
  toOrthogonalSide,
  toViewport,
  unionRects,
  withPreservedMeasured,
} from '@plugins/workspace-reactflow';

function makeItem(id: string, overrides?: Partial<CanvasItem>): CanvasItem {
  return {
    id,
    kind: 'image',
    title: `${id}.png`,
    sourcePath: `/photos/${id}.png`,
    archiveSource: null,
    mimeType: 'image/png',
    position: { x: 0, y: 0 },
    size: { width: 160, height: 120 },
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
  kind: CanvasRelation['kind'],
  label: string | null = null,
): CanvasRelation {
  return { id, sourceId, targetId, kind, label };
}

describe('workspace-reactflow converters', () => {
  it('maps relation kinds onto dedicated edge types, data, markers and colors', () => {
    const relations = new Map<string, CanvasRelation>([
      ['r-link', makeRelation('r-link', 'a', 'b', 'link', 'see also')],
      ['r-ref', makeRelation('r-ref', 'b', 'c', 'reference')],
      ['r-contains', makeRelation('r-contains', 'c', 'd', 'contains')],
      ['r-derived', makeRelation('r-derived', 'd', 'a', 'derived', 'v2')],
    ]);

    const edges = toFlowEdges(relations);
    expect(edges).toHaveLength(4);

    const byId = new Map(edges.map((edge) => [edge.id, edge]));
    expect(byId.get('r-link')?.type).toBe('smart');
    expect(byId.get('r-ref')?.type).toBe('smartStep');
    expect(byId.get('r-contains')?.type).toBe('smoothstep');
    expect(byId.get('r-derived')?.type).toBe('orthogonal');

    const link = byId.get('r-link');
    expect(link?.source).toBe('a');
    expect(link?.target).toBe('b');
    expect(link?.label).toBe('see also');
    expect(link?.data).toEqual({ kind: 'link', relationId: 'r-link', label: 'see also' });
    expect(link?.style).toMatchObject({ stroke: RELATION_KIND_COLORS.link });
    expect(link?.markerEnd).toEqual(EDGE_MARKER_END);
    expect(EDGE_MARKER_END.type).toBe('arrowclosed');
    expect(EDGE_MARKER_END.width).toBe(16);
    expect(EDGE_MARKER_END.height).toBe(16);

    // Untitled relations carry label null in data and undefined on the edge.
    expect(byId.get('r-ref')?.label).toBeUndefined();
    expect(byId.get('r-ref')?.data).toEqual({
      kind: 'reference',
      relationId: 'r-ref',
      label: null,
    });
    expect(RELATION_KIND_EDGE_TYPES).toEqual({
      link: 'smart',
      reference: 'smartStep',
      contains: 'smoothstep',
      derived: 'orthogonal',
    });
  });

  it('forwards optional handle ids and supports a global edge-type override', () => {
    const relations = new Map<string, CanvasRelation>([
      [
        'r-handles',
        {
          ...makeRelation('r-handles', 'a', 'b', 'derived'),
          sourceHandle: 'layer-out',
          targetHandle: 'layer',
        },
      ],
    ]);

    const [edge] = toFlowEdges(relations);
    expect(edge?.sourceHandle).toBe('layer-out');
    expect(edge?.targetHandle).toBe('layer');

    const [forced] = toFlowEdges(relations, 'smoothstep');
    expect(forced?.type).toBe('smoothstep');
    expect(relationKindToEdgeType('derived')).toBe('orthogonal');
  });

  it('converts items into flow nodes with absolute positions, selection and groups first', () => {
    const items = new Map<string, CanvasItem>([
      [
        'img',
        makeItem('img', {
          position: { x: 200, y: 100 },
          size: { width: 180, height: 140 },
          zIndex: 2,
        }),
      ],
      [
        'grp',
        makeItem('grp', {
          kind: 'group',
          position: { x: 50, y: 40 },
          size: { width: 500, height: 300 },
          zIndex: 0,
        }),
      ],
      [
        'child',
        makeItem('child', { kind: 'note', position: { x: 220, y: 130 }, parentGroupId: 'grp' }),
      ],
      ['folder', makeItem('folder', { kind: 'folder', position: { x: 600, y: 40 } })],
    ]);
    const selection = new Set(['img', 'child']);
    const expand = () => {};
    const nodes = toFlowNodes(items, selection, expand);

    expect(nodes.map((node) => node.id)).toEqual(['grp', 'folder', 'img', 'child']);
    expect(nodes.every((node) => node.type === 'canvasItem')).toBe(true);

    const img = nodes.find((node) => node.id === 'img');
    expect(img).toMatchObject({
      position: { x: 200, y: 100 },
      width: 180,
      height: 140,
      selected: true,
      zIndex: 2,
      style: { width: 180, height: 140 },
    });
    expect(img?.data.onExpandArchive).toBe(expand);
    // No React Flow parentId nesting: child keeps absolute coords.
    expect(img?.parentId).toBeUndefined();
    expect(nodes.find((node) => node.id === 'child')?.parentId).toBeUndefined();
    expect(nodes.find((node) => node.id === 'child')?.position).toEqual({ x: 220, y: 130 });
    expect(nodes.find((node) => node.id === 'child')?.selected).toBe(true);
    expect(nodes.find((node) => node.id === 'folder')?.selected).toBe(false);

    // Group child count: grp has one child, folder none.
    expect(nodes.find((node) => node.id === 'grp')?.data.childCount).toBe(1);
    expect(nodes.find((node) => node.id === 'folder')?.data.childCount).toBeUndefined();
  });

  it('preserves measured sizes from previously rendered nodes', () => {
    const items = new Map<string, CanvasItem>([['a', makeItem('a')]]);
    const previous = toFlowNodes(items, new Set(), () => {});
    const measured = previous.map((node) => ({ ...node, measured: { width: 160, height: 120 } }));
    const next = withPreservedMeasured(
      measured,
      toFlowNodes(items, new Set(), () => {}),
    );
    expect(next[0]?.measured).toEqual({ width: 160, height: 120 });
    // Unknown ids are left untouched.
    expect(withPreservedMeasured(measured, []).length).toBe(0);
  });

  it('keeps computeViewportBounds/toViewport math intact', () => {
    expect(computeViewportBounds({ x: 100, y: 50, zoom: 2 }, { width: 800, height: 600 })).toEqual({
      minX: -50,
      minY: -25,
      maxX: 350,
      maxY: 275,
    });
    // Degenerate zoom/container sizes fall back to 1 and 1280x720.
    const degenerate = computeViewportBounds({ x: 0, y: 0, zoom: 0 }, { width: 0, height: 0 });
    expect(degenerate.minX).toBeCloseTo(0);
    expect(degenerate.minY).toBeCloseTo(0);
    expect(degenerate.maxX).toBe(1280);
    expect(degenerate.maxY).toBe(720);
    expect(toViewport({ x: 10, y: 20, zoom: -3 }, { width: 0, height: 0 })).toEqual({
      x: 10,
      y: 20,
      zoom: 1,
      width: 1280,
      height: 720,
      bounds: { minX: -10, minY: -20, maxX: 1270, maxY: 700 },
    });
  });
});

describe('workspace-reactflow edge metadata helpers', () => {
  it('narrows edge data safely', () => {
    expect(readRelationEdgeData({ kind: 'derived', relationId: 'r1', label: 'x' })).toEqual({
      kind: 'derived',
      relationId: 'r1',
      label: 'x',
    });
    expect(readRelationEdgeData({ kind: 'bogus', relationId: 'r1' })).toBeNull();
    expect(readRelationEdgeData(null)).toBeNull();
    expect(readRelationEdgeData('nope')).toBeNull();
  });

  it('cycles relation kinds and exposes colors/port colors', () => {
    expect(cycleRelationKind('link')).toBe('reference');
    expect(cycleRelationKind('reference')).toBe('contains');
    expect(cycleRelationKind('contains')).toBe('derived');
    expect(cycleRelationKind('derived')).toBe('link');
    expect(getPortColor('image')).toBe('#f472b6');
    expect(getPortColor('file')).toBe('#60a5fa');
    expect(getPortColor('note')).toBe('#fbbf24');
    expect(getPortColor('folder')).toBe('#34d399');
    expect(getPortColor('group')).toBe('#34d399');
    expect(getPortColor('archive')).toBe('#c084fc');
  });

  it('builds the inserted note item at the edge midpoint', () => {
    const item = createInsertedNoteItem({ x: 300, y: 200 }, { now: 1700000000000, counter: 7 });
    expect(item).toEqual({
      id: 'note-1700000000000-7',
      kind: 'note',
      title: '插入节点',
      sourcePath: null,
      archiveSource: null,
      mimeType: null,
      position: { x: 260, y: 180 },
      size: { width: 80, height: 40 },
      rotation: 0,
      zIndex: 5,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: { manual: true },
    });
  });
});

describe('workspace-reactflow orthogonal routing', () => {
  it('maps React Flow positions to RealFlow sides', () => {
    expect(toOrthogonalSide('left')).toBe('left');
    expect(toOrthogonalSide('right')).toBe('right');
    expect(toOrthogonalSide('top')).toBe('top');
    expect(toOrthogonalSide('bottom')).toBe('bottom');
    expect(toOrthogonalSide(undefined)).toBe('right');
    expect(toOrthogonalSide('center')).toBe('right');
  });

  it('routes around an obstacle and never crosses its interior', () => {
    const obstacle = { x: 150, y: 40, width: 100, height: 120 };
    const result = buildOrthogonalPath({
      sourceX: 0,
      sourceY: 100,
      sourceSide: 'right',
      targetX: 400,
      targetY: 100,
      targetSide: 'left',
      obstacles: [obstacle],
    });

    expect(result.waypoints.length).toBeGreaterThanOrEqual(4);
    expect(result.waypoints[0]).toEqual({ x: 0, y: 100 });
    expect(result.waypoints[result.waypoints.length - 1]).toEqual({ x: 400, y: 100 });
    expect(result.path.startsWith('M 0 100')).toBe(true);
    expect(result.path).toContain(' L ');

    // Every horizontal segment that spans the obstacle's x-range must sit
    // outside its y-range (the route goes around, not through).
    const points = result.waypoints;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      const y = a.y;
      const minX = Math.min(a.x, b.x);
      const maxX = Math.max(a.x, b.x);
      const overlapsX = minX < obstacle.x + obstacle.width && maxX > obstacle.x;
      if (overlapsX && a.y === b.y) {
        const inside = y > obstacle.y && y < obstacle.y + obstacle.height;
        expect(inside).toBe(false);
      }
    }

    const mid = polylineMidpoint(result.waypoints);
    expect(result.labelX).toBe(mid.x);
    expect(result.labelY).toBe(mid.y);
  });

  it('passes through the direct horizontal path when no obstacle blocks it', () => {
    const result = buildOrthogonalPath({
      sourceX: 0,
      sourceY: 50,
      sourceSide: 'right',
      targetX: 300,
      targetY: 50,
      targetSide: 'left',
      obstacles: [],
    });
    expect(result.waypoints[0]).toEqual({ x: 0, y: 50 });
    expect(result.waypoints[result.waypoints.length - 1]).toEqual({ x: 300, y: 50 });
    expect(result.path).toBe('M 0 50 L 300 50');
  });

  it('formats SVG paths and collects obstacle rects excluding endpoints', () => {
    expect(pointsToSvgPath([])).toBe('');
    expect(
      pointsToSvgPath([
        { x: 0, y: 0 },
        { x: 10.126, y: 20.5 },
      ]),
    ).toBe('M 0 0 L 10.13 20.5');
    expect(
      polylineMidpoint([
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ]),
    ).toEqual({ x: 50, y: 0 });
    // Half arc length (150 of 300) along an L-shaped polyline lands a quarter
    // of the way into the 200px horizontal leg.
    expect(
      polylineMidpoint([
        { x: 0, y: 0 },
        { x: 0, y: 100 },
        { x: 200, y: 100 },
      ]),
    ).toEqual({
      x: 50,
      y: 100,
    });

    const rects = collectObstacleRects(
      [
        { id: 'a', position: { x: 0, y: 0 }, measured: { width: 100, height: 80 } },
        { id: 'b', position: { x: 200, y: 0 }, width: 50, height: 60 },
        { id: 'c', position: { x: 400, y: 0 } },
      ],
      new Set(['a']),
    );
    expect(rects).toEqual([{ x: 200, y: 0, width: 50, height: 60 }]);
  });
});

describe('workspace-reactflow helper-line snapping', () => {
  it('applies dx/dy from computeGuides and returns the guides', () => {
    const snap = snapDragPositions({
      rawPositions: new Map([['a', { x: 104, y: 50 }]]),
      sizes: new Map([['a', { width: 100, height: 60 }]]),
      others: [{ x: 100, y: 300, width: 100, height: 60 }],
      // Simulates RealFlow computeGuides snapping the left edge to x=100.
      computeGuides: (moving) => ({
        dx: 100 - moving.x,
        dy: 0,
        guides: [{ axis: 'x', value: 100, from: 42, to: 368 }],
      }),
      threshold: 6,
    });

    expect(snap.dx).toBe(-4);
    expect(snap.dy).toBe(0);
    expect(snap.positions.get('a')).toEqual({ x: 100, y: 50 });
    expect(snap.guides).toEqual([{ axis: 'x', value: 100, from: 42, to: 368 }]);
  });

  it('snaps multi-node drags by their union bounds and moves every dragged node equally', () => {
    let movingSeen: { x: number; y: number; width: number; height: number } | null = null;
    const snap = snapDragPositions({
      rawPositions: new Map([
        ['a', { x: 10, y: 10 }],
        ['b', { x: 200, y: 410 }],
      ]),
      sizes: new Map([
        ['a', { width: 100, height: 60 }],
        ['b', { width: 100, height: 60 }],
      ]),
      others: [],
      computeGuides: (moving) => {
        movingSeen = moving;
        return { dx: 2, dy: -5, guides: [{ axis: 'y', value: 5, from: 0, to: 480 }] };
      },
    });
    // Union: x 10..300 (width 290), y 10..470 (height 460).
    expect(movingSeen).toEqual({ x: 10, y: 10, width: 290, height: 460 });
    expect(snap.positions.get('a')).toEqual({ x: 12, y: 5 });
    expect(snap.positions.get('b')).toEqual({ x: 202, y: 405 });
    expect(snap.guides).toHaveLength(1);
  });

  it('degrades gracefully when no guide computer is registered', () => {
    const snap = snapDragPositions({
      rawPositions: new Map([['a', { x: 12.5, y: 33.25 }]]),
      sizes: new Map([['a', { width: 100, height: 60 }]]),
      others: [{ x: 12, y: 0, width: 100, height: 60 }],
      computeGuides: () => ({ dx: 0, dy: 0, guides: [] }),
    });
    expect(snap.positions.get('a')).toEqual({ x: 12.5, y: 33.25 });
    expect(snap.guides).toEqual([]);
    expect(snap.dx).toBe(0);
    expect(snap.dy).toBe(0);
  });

  it('recovers from a throwing guide computer and computes unionRects', () => {
    const snap = snapDragPositions({
      rawPositions: new Map([['a', { x: 0, y: 0 }]]),
      sizes: new Map([['a', { width: 10, height: 10 }]]),
      others: [],
      computeGuides: () => {
        throw new Error('boom');
      },
    });
    expect(snap.positions.get('a')).toEqual({ x: 0, y: 0 });
    expect(snap.guides).toEqual([]);
    expect(unionRects([])).toBeNull();
    expect(
      unionRects([
        { x: 10, y: 20, width: 30, height: 40 },
        { x: -5, y: 50, width: 10, height: 10 },
      ]),
    ).toEqual({ x: -5, y: 20, width: 45, height: 40 });
  });

  it('integrates with AssistService via the kernel', () => {
    const kernel = new FrontendKernel();
    const state = kernel.state;
    const dispose = kernel.assist.registerGuideComputer((moving, others, threshold) => {
      for (const other of others) {
        if (Math.abs(other.x - moving.x) <= (threshold ?? 5)) {
          return {
            dx: other.x - moving.x,
            dy: 0,
            guides: [{ axis: 'x', value: other.x, from: 0, to: 200 }],
          };
        }
      }
      return { dx: 0, dy: 0, guides: [] };
    });
    try {
      const snap = snapDragPositions({
        rawPositions: new Map([['a', { x: 103, y: 0 }]]),
        sizes: new Map([['a', { width: 50, height: 50 }]]),
        others: [{ x: 100, y: 100, width: 50, height: 50 }],
        computeGuides: (moving, rects, threshold) =>
          kernel.ctx.assist.computeGuides(moving, rects, threshold),
      });
      expect(snap.positions.get('a')?.x).toBe(100);
      expect(snap.guides).toHaveLength(1);
      expect(state.getState().items.size).toBe(0);
    } finally {
      dispose();
    }
    // After disposing, snapping is a no-op again.
    const after = snapDragPositions({
      rawPositions: new Map([['a', { x: 103, y: 0 }]]),
      sizes: new Map([['a', { width: 50, height: 50 }]]),
      others: [{ x: 100, y: 100, width: 50, height: 50 }],
      computeGuides: (moving, rects, threshold) =>
        kernel.ctx.assist.computeGuides(moving, rects, threshold),
    });
    expect(after.positions.get('a')?.x).toBe(103);
    expect(after.guides).toEqual([]);
  });
});

describe('workspace-reactflow group attachment', () => {
  const items = new Map<string, CanvasItem>([
    [
      'outer',
      makeItem('outer', {
        kind: 'group',
        position: { x: 0, y: 0 },
        size: { width: 600, height: 400 },
      }),
    ],
    [
      'inner',
      makeItem('inner', {
        kind: 'folder',
        position: { x: 100, y: 100 },
        size: { width: 200, height: 200 },
      }),
    ],
    [
      'node-out',
      makeItem('node-out', {
        kind: 'image',
        position: { x: 500, y: 20 },
        size: { width: 80, height: 60 },
      }),
    ],
    [
      'node-in',
      makeItem('node-in', {
        kind: 'image',
        position: { x: 500, y: 20 },
        size: { width: 80, height: 60 },
        parentGroupId: 'outer',
      }),
    ],
    [
      'child',
      makeItem('child', { kind: 'note', position: { x: 150, y: 150 }, parentGroupId: 'outer' }),
    ],
  ]);

  it('finds the smallest containing group/folder and skips self', () => {
    expect(findContainingGroup({ x: 120, y: 120 }, 'x', items)?.id).toBe('inner');
    expect(findContainingGroup({ x: 50, y: 50 }, 'x', items)?.id).toBe('outer');
    expect(findContainingGroup({ x: 590, y: 390 }, 'x', items)?.id).toBe('outer');
    expect(findContainingGroup({ x: 900, y: 900 }, 'x', items)).toBeNull();
    // A group never considers itself a parent.
    expect(findContainingGroup({ x: 10, y: 10 }, 'outer', items)).toBeNull();
  });

  it('computes reparent requests when dropping inside or outside a group', () => {
    const reparents = computeReparents(
      [
        {
          id: 'node-out',
          kind: 'image',
          position: { x: 500, y: 20 },
          size: { width: 80, height: 60 },
          parentGroupId: null,
        },
        // Center (660, 50): outside the outer group's 0..600 bounds.
        {
          id: 'node-in',
          kind: 'image',
          position: { x: 620, y: 20 },
          size: { width: 80, height: 60 },
          parentGroupId: 'outer',
        },
        // Center (150, 150): inside the smaller inner folder, so re-attached to it.
        {
          id: 'node-re',
          kind: 'file',
          position: { x: 110, y: 120 },
          size: { width: 80, height: 60 },
          parentGroupId: 'outer',
        },
      ],
      items,
    );
    expect(reparents).toEqual([
      { id: 'node-out', parentGroupId: 'outer', position: { x: 500, y: 20 } },
      { id: 'node-in', parentGroupId: null, position: { x: 620, y: 20 } },
      { id: 'node-re', parentGroupId: 'inner', position: { x: 110, y: 120 } },
    ]);

    // Unchanged parentage produces no request; group nodes are skipped.
    // `child` (center 230,210) sits inside the smaller `inner` folder, so when
    // it is already attached there nothing changes.
    const noops = computeReparents(
      [
        {
          id: 'child',
          kind: 'note',
          position: { x: 150, y: 150 },
          size: { width: 160, height: 120 },
          parentGroupId: 'inner',
        },
        {
          id: 'outer',
          kind: 'group',
          position: { x: 0, y: 0 },
          size: { width: 600, height: 400 },
          parentGroupId: null,
        },
      ],
      items,
    );
    expect(noops).toEqual([]);
    // Dropping `child` at the same spot but attached to `outer` re-attaches it
    // to the smallest containing group (`inner`).
    const nested = computeReparents(
      [
        {
          id: 'child',
          kind: 'note',
          position: { x: 150, y: 150 },
          size: { width: 160, height: 120 },
          parentGroupId: 'outer',
        },
      ],
      items,
    );
    expect(nested).toEqual([{ id: 'child', parentGroupId: 'inner', position: { x: 150, y: 150 } }]);
  });

  it('counts children per group', () => {
    const counts = countChildrenByGroup(items);
    expect(counts.get('outer')).toBe(2);
    expect(counts.has('inner')).toBe(false);
  });
});


it('never serializes invalid hidden-canvas camera geometry', () => {
  const view = toViewport({ x: NaN, y: Infinity, zoom: NaN }, { width: Infinity, height: 0 });
  expect(view).toEqual({ x:0,y:0,zoom:1,width:1280,height:720,
    bounds:{minX:-0,minY:-0,maxX:1280,maxY:720} });
  for (const value of [view.x,view.y,view.zoom,view.width,view.height,...Object.values(view.bounds)]) {
    expect(Number.isFinite(value)).toBe(true);
  }
});
