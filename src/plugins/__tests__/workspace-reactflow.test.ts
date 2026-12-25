import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import {
  EDGE_MARKER_END,
  EMPTY_LINEAGE_VIEW,
  EMPTY_WORKSPACE_ACTIONS,
  LINEAGE_NODE_DIM_OPACITY,
  LINEAGE_RELATION_DIM_OPACITY,
  RELATION_KIND_COLORS,
  RELATION_KIND_EDGE_TYPES,
  WorkspaceActionsContext,
  buildLineageView,
  buildOrthogonalPath,
  buildSchemaCardLayout,
  collectObstacleRects,
  computeReparents,
  computeViewportBounds,
  computeVisibleGraph,
  countChildrenByGroup,
  createInsertedNoteItem,
  cycleRelationKind,
  findContainingGroup,
  getPortColor,
  hasDefaultSchemaPorts,
  lineageNodeOpacity,
  lineageNodeRole,
  lineageRelationOpacity,
  pointsToSvgPath,
  polylineMidpoint,
  readRelationEdgeData,
  relationKindToEdgeType,
  schemaPortColor,
  snapDragPositions,
  toFlowEdges,
  toFlowNodes,
  toOrthogonalSide,
  toViewport,
  unionRects,
  visibleGraphsEqual,
  withPreservedMeasured,
} from '@plugins/workspace-reactflow';
import type {
  FolderContainerServiceLike,
  LineagePayloadLike,
  RelationCardModelLike,
} from '@plugins/workspace-reactflow';
import { ReactFlowWorkspace } from '@plugins/workspace-reactflow/components/ReactFlowWorkspace';
import { featureFolderContainerPlugin } from '@plugins/feature-folder-container';
import { featureFileRelationCardPlugin } from '@plugins/feature-file-relation-card';
import { featureLineageTrackerPlugin } from '@plugins/feature-lineage-tracker';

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
      title: 'Inserted Node',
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

describe('workspace-reactflow workspace component', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders inside a FrontendKernel without throwing and wires empty actions', () => {
    const kernel = new FrontendKernel();
    kernel.state.enqueueUpserts([
      makeItem('a', { position: { x: 0, y: 0 } }),
      makeItem('b', { kind: 'note', position: { x: 320, y: 80 } }),
    ]);
    kernel.state.flush();
    kernel.state.setRelations([makeRelation('r1', 'a', 'b', 'link', 'hello')]);

    const { container } = render(createElement(ReactFlowWorkspace, { ctx: kernel.ctx }));
    expect(container.querySelector('.fl-rf-workspace')).not.toBeNull();
    expect(container.querySelector('.react-flow')).not.toBeNull();
    // Legend + smart routing toggle are rendered as a Panel.
    expect(container.querySelector('.fl-rf-legend')).not.toBeNull();
    expect(container.querySelector('.fl-rf-legend-toggle')?.textContent).toBe('Smart routing: on');

    expect(EMPTY_WORKSPACE_ACTIONS.getRelations()).toEqual([]);
    expect(WorkspaceActionsContext).toBeDefined();
  });

  it('shows connection rejection feedback from the kernel event', () => {
    const kernel = new FrontendKernel();
    kernel.state.enqueueUpserts([makeItem('a'), makeItem('b')]);
    kernel.state.flush();
    const { container } = render(createElement(ReactFlowWorkspace, { ctx: kernel.ctx }));

    act(() => {
      kernel.ctx.emit('canvas:connection-rejected', {
        sourceId: 'a',
        targetId: 'b',
        reason: 'self loop',
      });
    });

    const toast = container.querySelector('[data-testid="connection-rejected"]');
    expect(toast?.textContent).toContain('Connection rejected: self loop');
  });

  it('reacts to fit-view intent without throwing', () => {
    const kernel = new FrontendKernel();
    const { container } = render(createElement(ReactFlowWorkspace, { ctx: kernel.ctx }));
    expect(() =>
      act(() => {
        kernel.ctx.emit('intent:fit-view', { padding: 0.3 });
      }),
    ).not.toThrow();
    expect(container.querySelector('.fl-rf-workspace')).not.toBeNull();
  });
});

function makeFakeFolderService(
  overrides?: Partial<FolderContainerServiceLike>,
): FolderContainerServiceLike {
  return {
    isCollapsed: () => false,
    getCollapsedIds: () => [],
    getHiddenIds: () => new Set(),
    getProxiedRelations: () => [],
    getCollapsedInfo: () => new Map(),
    toggle: () => false,
    setCollapsed: () => false,
    findCollapsedAt: () => null,
    ...overrides,
  };
}

describe('workspace-reactflow collapsible container visibility', () => {
  it('is inactive when there is no service or nothing is collapsed', () => {
    expect(computeVisibleGraph(undefined).active).toBe(false);
    expect(computeVisibleGraph(null).active).toBe(false);
    const inactive = computeVisibleGraph(makeFakeFolderService());
    expect(inactive.active).toBe(false);
    expect(inactive.hiddenIds.size).toBe(0);
    expect(inactive.relations).toEqual([]);
  });

  it('hides descendants, surfaces collapsed container info and proxies relations', () => {
    const service = makeFakeFolderService({
      getCollapsedIds: () => ['folder'],
      getHiddenIds: () => new Set(['child1', 'child2', 'nested']),
      getCollapsedInfo: () =>
        new Map([
          [
            'folder',
            { id: 'folder', hiddenCount: 2, bounds: { x: 0, y: 0, width: 300, height: 200 } },
          ],
          // Nested collapsed container that is hidden itself must not surface.
          [
            'nested',
            { id: 'nested', hiddenCount: 1, bounds: { x: 10, y: 10, width: 50, height: 50 } },
          ],
        ]),
      getProxiedRelations: () => [
        {
          id: 'r-cross',
          sourceId: 'folder',
          targetId: 'outside',
          kind: 'link',
          label: 'out',
          sourceProxied: true,
          targetProxied: false,
          original: {
            id: 'r-cross',
            sourceId: 'child1',
            targetId: 'outside',
            kind: 'link',
            label: 'out',
            sourceHandle: 'ref-out',
            targetHandle: 'in',
          },
        },
      ],
    });

    const graph = computeVisibleGraph(service);
    expect(graph.active).toBe(true);
    expect([...graph.hiddenIds].sort()).toEqual(['child1', 'child2', 'nested']);
    expect(graph.collapsed.has('folder')).toBe(true);
    expect(graph.collapsed.get('folder')?.hiddenCount).toBe(2);
    expect(graph.collapsed.has('nested')).toBe(false);
    // Proxied endpoint redirects to the collapsed container; the proxied side's
    // field-level handle is dropped, the untouched side keeps its handle.
    expect(graph.relations).toEqual([
      {
        id: 'r-cross',
        sourceId: 'folder',
        targetId: 'outside',
        kind: 'link',
        label: 'out',
        targetHandle: 'in',
      },
    ]);

    // Visible nodes exclude hidden ids but keep the collapsed container, with
    // the `collapsed` badge metadata attached.
    const items = new Map<string, CanvasItem>([
      [
        'folder',
        makeItem('folder', { kind: 'folder', title: 'Folder', size: { width: 300, height: 200 } }),
      ],
      ['child1', makeItem('child1', { parentGroupId: 'folder' })],
      ['outside', makeItem('outside', { position: { x: 500, y: 0 } })],
    ]);
    const nodes = toFlowNodes(items, new Set(['outside']), () => {}, {
      hiddenIds: graph.hiddenIds,
      collapsed: graph.collapsed,
    });
    expect(nodes.map((node) => node.id)).toEqual(['folder', 'outside']);
    const folderNode = nodes.find((node) => node.id === 'folder');
    expect(folderNode?.data.collapsed).toBe(true);
    expect(folderNode?.data.collapsedHiddenCount).toBe(2);
    expect(folderNode?.data.childCount).toBe(1);
    expect(nodes.find((node) => node.id === 'outside')?.data.collapsed).toBeUndefined();
  });

  it('falls back to inactive when the service throws and compares graphs structurally', () => {
    const throwing = makeFakeFolderService({
      getCollapsedIds: () => ['folder'],
      getHiddenIds: () => {
        throw new Error('boom');
      },
    });
    expect(computeVisibleGraph(throwing).active).toBe(false);

    const graphA = computeVisibleGraph(
      makeFakeFolderService({
        getCollapsedIds: () => ['folder'],
        getHiddenIds: () => new Set(['child']),
      }),
    );
    const graphB = computeVisibleGraph(
      makeFakeFolderService({
        getCollapsedIds: () => ['folder'],
        getHiddenIds: () => new Set(['child']),
      }),
    );
    const graphC = computeVisibleGraph(
      makeFakeFolderService({
        getCollapsedIds: () => ['folder'],
        getHiddenIds: () => new Set(['other']),
      }),
    );
    expect(visibleGraphsEqual(graphA, graphB)).toBe(true);
    expect(visibleGraphsEqual(graphA, graphC)).toBe(false);
    expect(visibleGraphsEqual(graphA, computeVisibleGraph(undefined))).toBe(false);
  });

  it('renders the workspace with a real folder-container plugin without throwing', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureFolderContainerPlugin);
    await kernel.boot({ loadConfig: false });
    kernel.state.commitGraph({
      upserts: [
        makeItem('folder', {
          kind: 'folder',
          title: 'Photos',
          position: { x: 0, y: 0 },
          size: { width: 300, height: 200 },
        }),
        makeItem('child', { position: { x: 20, y: 20 }, parentGroupId: 'folder' }),
        makeItem('outside', { position: { x: 600, y: 0 } }),
      ],
      relations: new Map([
        ['r1', makeRelation('r1', 'child', 'outside', 'link')],
        ['r2', makeRelation('r2', 'folder', 'outside', 'contains')],
      ]),
    });

    const { container } = render(createElement(ReactFlowWorkspace, { ctx: kernel.ctx }));
    expect(container.querySelector('.fl-rf-workspace')).not.toBeNull();

    expect(() =>
      act(() => {
        kernel.ctx.emit('intent:toggle-folder-collapse', { itemId: 'folder' });
      }),
    ).not.toThrow();

    expect(kernel.state.getState().items.get('folder')?.metadata.collapsed).toBe(true);
    expect(kernel.ctx.get('folderContainer')?.getHiddenIds().has('child')).toBe(true);
    kernel.dispose();
  });
});

describe('workspace-reactflow lineage highlight', () => {
  const payload: LineagePayloadLike = {
    selectedIds: ['b'],
    ancestorIds: ['a'],
    descendantIds: ['c'],
    upstreamRelationIds: ['r-ab'],
    downstreamRelationIds: ['r-bc'],
    nodes: [
      { id: 'a', role: 'source', opacity: 1 },
      { id: 'b', role: 'selected', opacity: 1 },
      { id: 'c', role: 'target', opacity: 1 },
      { id: 'd', role: 'dimmed', opacity: 0.25 },
    ],
    relations: [
      { id: 'r-ab', role: 'upstream' },
      { id: 'r-bc', role: 'downstream' },
      { id: 'r-cd', role: 'dimmed' },
    ],
  };

  it('builds style maps and clears on inactive payloads', () => {
    expect(buildLineageView(null)).toBe(EMPTY_LINEAGE_VIEW);
    expect(buildLineageView({ ...payload, selectedIds: [] })).toBe(EMPTY_LINEAGE_VIEW);

    const view = buildLineageView(payload);
    expect(view.active).toBe(true);
    expect(view.nodes.get('a')).toEqual({ role: 'source', opacity: 1 });
    expect(view.nodes.get('d')).toEqual({ role: 'dimmed', opacity: 0.25 });
    expect(view.relations.get('r-ab')).toEqual({ role: 'upstream' });
    expect(view.relations.get('r-cd')).toEqual({ role: 'dimmed' });

    expect(lineageNodeOpacity(view, 'a')).toBe(1);
    expect(lineageNodeOpacity(view, 'd')).toBe(LINEAGE_NODE_DIM_OPACITY);
    expect(lineageNodeOpacity(view, 'unknown')).toBe(1);
    expect(lineageNodeRole(view, 'd')).toBe('dimmed');
    expect(lineageNodeRole(view, 'unknown')).toBeNull();
    // Any relation not listed in an active lineage view is dimmed.
    expect(lineageRelationOpacity(view, 'r-ab')).toBe(1);
    expect(lineageRelationOpacity(view, 'r-cd')).toBe(LINEAGE_RELATION_DIM_OPACITY);
    expect(lineageRelationOpacity(view, 'r-missing')).toBe(LINEAGE_RELATION_DIM_OPACITY);

    // Inactive view never dims anything.
    expect(lineageNodeOpacity(EMPTY_LINEAGE_VIEW, 'd')).toBe(1);
    expect(lineageNodeRole(EMPTY_LINEAGE_VIEW, 'd')).toBeNull();
    expect(lineageRelationOpacity(EMPTY_LINEAGE_VIEW, 'r-missing')).toBe(1);
  });

  it('applies dimming and role classes to nodes and edges', () => {
    const view = buildLineageView(payload);
    const items = new Map<string, CanvasItem>([
      ['a', makeItem('a')],
      ['b', makeItem('b')],
      ['c', makeItem('c')],
      ['d', makeItem('d')],
    ]);
    const nodes = toFlowNodes(items, new Set(['b']), () => {}, { lineage: view });
    const byId = new Map(nodes.map((node) => [node.id, node]));
    expect(byId.get('a')?.style?.opacity).toBeUndefined();
    expect(byId.get('a')?.data.lineageRole).toBe('source');
    expect(byId.get('b')?.data.lineageRole).toBe('selected');
    expect(byId.get('c')?.data.lineageRole).toBe('target');
    expect(byId.get('d')?.data.lineageRole).toBe('dimmed');
    expect(byId.get('d')?.style?.opacity).toBe(LINEAGE_NODE_DIM_OPACITY);

    // Without lineage options nothing is dimmed or role-tagged.
    const plain = toFlowNodes(items, new Set(), () => {});
    expect(plain.every((node) => node.style?.opacity === undefined)).toBe(true);
    expect(plain.every((node) => node.data.lineageRole === undefined)).toBe(true);

    const relations = new Map<string, CanvasRelation>([
      ['r-ab', makeRelation('r-ab', 'a', 'b', 'link')],
      ['r-bc', makeRelation('r-bc', 'b', 'c', 'link')],
      ['r-cd', makeRelation('r-cd', 'c', 'd', 'link')],
      ['r-other', makeRelation('r-other', 'a', 'c', 'contains')],
    ]);
    const edges = toFlowEdges(relations, undefined, { lineage: view });
    const edgeById = new Map(edges.map((edge) => [edge.id, edge]));
    expect(edgeById.get('r-ab')?.style?.opacity).toBeUndefined();
    expect(edgeById.get('r-cd')?.style?.opacity).toBe(LINEAGE_RELATION_DIM_OPACITY);
    expect(edgeById.get('r-other')?.style?.opacity).toBe(LINEAGE_RELATION_DIM_OPACITY);
    // Colors survive dimming.
    expect(edgeById.get('r-cd')?.style?.stroke).toBe(RELATION_KIND_COLORS.link);
  });

  it('renders the workspace with the real lineage + flow-assist plugins without throwing', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureLineageTrackerPlugin);
    await kernel.boot({ loadConfig: false });
    kernel.state.commitGraph({
      upserts: [
        makeItem('a'),
        makeItem('b', { position: { x: 300, y: 0 } }),
        makeItem('c', { position: { x: 600, y: 0 } }),
      ],
      relations: new Map([
        ['r-ab', makeRelation('r-ab', 'a', 'b', 'link')],
        ['r-bc', makeRelation('r-bc', 'b', 'c', 'reference')],
      ]),
    });
    const { container } = render(createElement(ReactFlowWorkspace, { ctx: kernel.ctx }));
    expect(container.querySelector('.fl-rf-workspace')).not.toBeNull();
    expect(() =>
      act(() => {
        kernel.state.setSelection(['b']);
      }),
    ).not.toThrow();
    expect(() =>
      act(() => {
        kernel.state.setSelection([]);
      }),
    ).not.toThrow();
    kernel.dispose();
  });
});

describe('workspace-reactflow schema cards', () => {
  const model: RelationCardModelLike = {
    itemId: 'src',
    title: 'source.psd',
    kindLabel: 'FILE',
    subtitle: '/source.psd',
    rows: [
      {
        id: 'row-layers',
        label: 'Layers',
        value: 'Background, Portrait',
        ports: [
          { id: 'layer', label: 'layer', dataType: 'layer', kind: 'target' },
          { id: 'layer-out', label: 'layer', dataType: 'layer', kind: 'source' },
        ],
      },
      {
        id: 'row-tags',
        label: 'Tags',
        value: 'cover',
        ports: [
          { id: 'tag', label: 'tag', dataType: 'meta', kind: 'target' },
          { id: 'tag-out', label: 'tag', dataType: 'meta', kind: 'source' },
        ],
      },
    ],
    inputPorts: [
      { id: 'in', label: 'Link', dataType: 'asset', kind: 'target' },
      { id: 'layer', label: 'layer', dataType: 'layer', kind: 'target' },
      { id: 'tag', label: 'tag', dataType: 'meta', kind: 'target' },
    ],
    outputPorts: [
      { id: 'layer-out', label: 'layer', dataType: 'layer', kind: 'source' },
      { id: 'tag-out', label: 'tag', dataType: 'meta', kind: 'source' },
      { id: 'out', label: 'Link', dataType: 'output', kind: 'source' },
    ],
    defaultTargetHandleId: 'in',
    defaultSourceHandleId: 'out',
  };

  it('computes per-row port offsets, header handles and the natural card height', () => {
    const layout = buildSchemaCardLayout(model);
    expect(layout.title).toBe('source.psd');
    expect(layout.rows).toHaveLength(2);
    expect(layout.headerHeight).toBe(36);
    expect(layout.rowHeight).toBe(30);
    // 36 header + 2 rows * 30 + 14 footer padding = 110.
    expect(layout.height).toBe(110);
    expect(layout.rows[0]?.top).toBe(36);
    expect(layout.rows[0]?.ports[0]).toMatchObject({
      id: 'layer',
      kind: 'target',
      top: 51,
      color: '#60a5fa',
    });
    expect(layout.rows[0]?.ports[1]).toMatchObject({
      id: 'layer-out',
      kind: 'source',
      top: 51,
      color: '#60a5fa',
    });
    expect(layout.rows[1]?.top).toBe(66);
    expect(layout.rows[1]?.ports[0]).toMatchObject({ id: 'tag', top: 81, color: '#fbbf24' });
    // Default in/out handles sit at the header's vertical center.
    expect(layout.defaultInput).toMatchObject({ id: 'in', top: 18, color: '#f472b6' });
    expect(layout.defaultOutput).toMatchObject({ id: 'out', top: 18, color: '#c084fc' });
    expect(hasDefaultSchemaPorts(layout)).toBe(true);

    // Empty-row models still respect the minimum card height.
    const bare = buildSchemaCardLayout({ ...model, rows: [] });
    expect(bare.height).toBe(80);
    expect(schemaPortColor('entry')).toBe('#34d399');
    expect(schemaPortColor('unknown')).toBe('#94a3b8');
  });

  it('attaches schema layouts to node data and grows the node to fit rows', () => {
    const items = new Map<string, CanvasItem>([
      ['src', makeItem('src', { kind: 'file', size: { width: 200, height: 100 } })],
    ]);
    const schemaMap = new Map<string, RelationCardModelLike>([['src', model]]);
    const nodes = toFlowNodes(items, new Set(), () => {}, { schemaCards: schemaMap });
    const node = nodes[0];
    expect(node?.data.schema?.rows).toHaveLength(2);
    expect(node?.height).toBe(110);
    expect(node?.style?.height).toBe(110);
    expect(node?.width).toBe(200);

    // Without schema mode the node keeps its own size and has no schema data.
    const plain = toFlowNodes(items, new Set(), () => {});
    expect(plain[0]?.data.schema).toBeUndefined();
    expect(plain[0]?.height).toBe(100);

    // Schema changes do not preserve a stale measured size.
    const measured = nodes.map((n) => ({ ...n, measured: { width: 200, height: 110 } }));
    const grownModel: RelationCardModelLike = {
      ...model,
      rows: [
        ...model.rows,
        { id: 'row-refs', label: 'Refs', value: 'a.png', ports: [] },
        { id: 'row-export', label: 'Export', value: 'png', ports: [] },
      ],
    };
    const grown = toFlowNodes(items, new Set(), () => {}, {
      schemaCards: new Map([['src', grownModel]]),
    });
    const preserved = withPreservedMeasured(measured, grown);
    expect(preserved[0]?.height).toBe(170);
    expect(preserved[0]?.measured).toBeUndefined();
  });

  it('renders the workspace with the real file-relation-card plugin toggling schema mode', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureFileRelationCardPlugin);
    await kernel.boot({ loadConfig: false });
    kernel.state.commitGraph({
      upserts: [
        makeItem('a', {
          kind: 'file',
          metadata: { layers: 'Background', refs: 'x.png', export: 'png' },
        }),
        makeItem('b', {
          kind: 'file',
          position: { x: 400, y: 0 },
          metadata: { tags: 't1', layers: 'Base' },
        }),
      ],
      relations: new Map([
        [
          'r-field',
          {
            ...makeRelation('r-field', 'a', 'b', 'reference'),
            sourceHandle: 'ref-out',
            targetHandle: 'in',
          },
        ],
      ]),
    });
    const { container } = render(createElement(ReactFlowWorkspace, { ctx: kernel.ctx }));
    expect(container.querySelector('.fl-rf-workspace')).not.toBeNull();

    expect(() =>
      act(() => {
        kernel.ctx.get('fileRelationCard')?.setSchemaMode(true);
      }),
    ).not.toThrow();
    expect(() =>
      act(() => {
        kernel.ctx.get('fileRelationCard')?.setSchemaMode(false);
      }),
    ).not.toThrow();
    kernel.dispose();
  });
});
