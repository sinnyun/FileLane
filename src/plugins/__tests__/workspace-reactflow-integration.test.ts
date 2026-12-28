import { createElement } from 'react';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import {
  EMPTY_LINEAGE_VIEW,
  EMPTY_WORKSPACE_ACTIONS,
  LINEAGE_NODE_DIM_OPACITY,
  LINEAGE_RELATION_DIM_OPACITY,
  MAX_FOLDER_CARD_PREVIEWS,
  RELATION_KIND_COLORS,
  WorkspaceActionsContext,
  buildLineageView,
  buildOrthogonalPath,
  buildSchemaCardLayout,
  collectObstacleRects,
  computeVisibleGraph,
  computeEdgeCorridor,
  hasDefaultSchemaPorts,
  lineageNodeOpacity,
  lineageNodeRole,
  lineageRelationOpacity,
  schemaPortColor,
  toFlowEdges,
  toFlowNodes,
  visibleGraphsEqual,
  withPreservedMeasured,
} from '@plugins/workspace-reactflow';
import type {
  FolderContainerServiceLike,
  LineagePayloadLike,
  RelationCardModelLike,
} from '@plugins/workspace-reactflow';
import { ReactFlowWorkspace } from '@plugins/workspace-reactflow/components/ReactFlowWorkspace';
import { withFlowSelection } from '@plugins/workspace-reactflow/logic/converters';
import { featureFolderContainerPlugin } from '@plugins/feature-folder-container';
import {
  computeCanvasSwimlaneFrame,
  computeSwimlaneArrangePatches,
  findSwimlaneAtPoint,
  SWIMLANE_GAP,
} from '@plugins/workspace-reactflow/logic/swimlanes';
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
    expect(container.querySelector('.fl-rf-legend-toggle')?.textContent).toBe('智能路由：开启');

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
    expect(toast?.textContent).toContain('连接被拒绝：self loop');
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

  it('caps folder card childPreviews at MAX_FOLDER_CARD_PREVIEWS and keeps unchanged node data stable', () => {
    const items = new Map<string, CanvasItem>();
    items.set('big-folder', makeItem('big-folder', { kind: 'folder', title: 'restored' }));
    for (let i = 0; i < 300; i += 1) {
      items.set(
        `child-${i}`,
        makeItem(`child-${i}`, {
          kind: i % 2 === 0 ? 'image' : 'file',
          parentGroupId: 'big-folder',
        }),
      );
    }
    const expand = () => {};
    const first = toFlowNodes(items, new Set(), expand);
    const folderNode = first.find((n) => n.id === 'big-folder');
    expect(folderNode?.data.childCount).toBe(300);
    expect(folderNode?.data.childPreviews?.length).toBe(MAX_FOLDER_CARD_PREVIEWS);

    // Rebuilding with identical inputs preserves `data` identity via withPreservedMeasured.
    const second = withPreservedMeasured(first, toFlowNodes(items, new Set(), expand));
    expect(second.find((n) => n.id === 'big-folder')?.data).toBe(folderNode?.data);
    expect(second.find((n) => n.id === 'big-folder')).toBe(folderNode);
  });

  it('reconciles selection without replacing unmeasured unchanged node objects or transient positions', () => {
    const expand = () => {};
    const items = new Map(['a', 'b', 'c'].map((id) => [id, makeItem(id)]));
    const initial = toFlowNodes(items, new Set(['a']), expand);
    const moved = { ...initial[0]!, position: { x: 300, y: 500 }, dragging: true };
    const duringDrag = [moved, ...initial.slice(1)];
    const next = withFlowSelection(duringDrag, new Set(['a', 'b']));
    expect(next[0]).toBe(moved);
    expect(next[1]?.selected).toBe(true);
    expect(next[2]).toBe(duringDrag[2]);
    expect(withFlowSelection(next, new Set(['a', 'b']))).toBe(next);

    const rebuilt = withPreservedMeasured(initial, toFlowNodes(items, new Set(['b']), expand));
    expect(rebuilt[2]).toBe(initial[2]);
  });

  it('isolates viewport updates from non-viewport state subscribers', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });
    let nonViewportCalls = 0;
    let viewportCalls = 0;
    const unsubGraph = kernel.state.subscribeNonViewport(() => {
      nonViewportCalls += 1;
    });
    const unsubVp = kernel.state.subscribeViewport(() => {
      viewportCalls += 1;
    });

    const snapBefore = kernel.state.getNonViewportState();
    kernel.state.setViewport({
      x: 120,
      y: 240,
      zoom: 1.5,
      width: 1280,
      height: 720,
      bounds: { minX: -80, minY: -160, maxX: 773, maxY: 320 },
    });
    expect(viewportCalls).toBe(1);
    expect(nonViewportCalls).toBe(0);
    expect(kernel.state.getNonViewportState()).toBe(snapBefore);

    kernel.state.enqueueUpserts([makeItem('n1')]);
    kernel.state.flush();
    expect(nonViewportCalls).toBe(1);
    expect(kernel.state.getNonViewportState().items.has('n1')).toBe(true);

    unsubGraph();
    unsubVp();
    kernel.dispose();
  });

  it('culls distant obstacle nodes outside the edge corridor during orthogonal routing', () => {
    const distantNodes = Array.from({ length: 200 }, (_, i) => ({
      id: `far-${i}`,
      position: { x: 5000 + (i % 20) * 200, y: 5000 + Math.floor(i / 20) * 200 },
      measured: { width: 160, height: 120 },
    }));
    const nearNode = {
      id: 'near-blocker',
      position: { x: 200, y: 50 },
      measured: { width: 120, height: 100 },
    };
    const corridor = computeEdgeCorridor(0, 100, 500, 100, 80);
    const rects = collectObstacleRects(
      [...distantNodes, nearNode],
      new Set(['src', 'dst']),
      corridor,
    );
    expect(rects).toHaveLength(1);
    expect(rects[0]).toEqual({ x: 200, y: 50, width: 120, height: 100 });

    const start = performance.now();
    const routed = buildOrthogonalPath({
      sourceX: 0,
      sourceY: 100,
      sourceSide: 'right',
      targetX: 500,
      targetY: 100,
      targetSide: 'left',
      obstacles: [
        ...distantNodes.map((n) => ({ x: n.position.x, y: n.position.y, width: 160, height: 120 })),
        rects[0]!,
      ],
    });
    const elapsed = performance.now() - start;
    expect(routed.waypoints.length).toBeGreaterThanOrEqual(2);
    expect(elapsed).toBeLessThan(100);
  });

  it('measures each track independently and only accepts drops inside its body', () => {
    const item = makeItem('brief', {
      position: { x: -40, y: -60 },
      size: { width: 390, height: 510 },
    });
    const nested = makeItem('nested', {
      parentGroupId: item.id,
      position: { x: 5000, y: 5000 },
    });
    const items = new Map([[item.id, item], [nested.id, nested]]);
    const plan = computeCanvasSwimlaneFrame(items, {}, 'arrange');
    const origins = plan.lanes.map((lane) => lane.x);
    const frame = computeCanvasSwimlaneFrame(items, {}, origins);
    const first = frame.lanes[0]!;
    const second = frame.lanes[1]!;
    expect(first.x).toBeLessThan(item.position.x);
    expect(first.y + frame.headerHeight).toBeLessThan(item.position.y);
    expect(first.x + first.width).toBeGreaterThan(item.position.x + item.size.width);
    expect(first.y + first.height).toBeGreaterThan(item.position.y + item.size.height);
    expect(first.height).toBeLessThan(700);
    expect(first.itemIds).toEqual(['brief']);
    expect(first.height).toBeGreaterThan(second.height);
    const x = second.x + 10;
    expect(findSwimlaneAtPoint({ x, y: second.y + 1 }, frame)).toBeNull();
    expect(findSwimlaneAtPoint({ x, y: second.y + frame.headerHeight + 1 }, frame)).toBe(second);
    expect(findSwimlaneAtPoint({ x, y: second.y + second.height + 1 }, frame)).toBeNull();
    const cleared = computeCanvasSwimlaneFrame(new Map(), {}, origins);
    expect(cleared.lanes[0]!.height).toBeLessThan(first.height);
    expect(cleared.lanes[0]!.width).toBeLessThan(first.width);
    expect(cleared.lanes[1]!.x).toBeLessThan(second.x);
    expect(cleared.lanes[1]!.height).toEqual(second.height);
  });

  it('aligns headers and shifts the following lanes and their cards in one undo step', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });
    kernel.state.commitGraph({
      upserts: [
        makeItem('folder', { kind: 'folder' }),
        makeItem('design', { metadata: { stage: '01 设计主题' } }),
        makeItem('other', { metadata: { stage: '01 设计主题' } }),
        makeItem('print', { metadata: { stage: '03 制作文件' } }),
      ],
    });
    const { container } = render(createElement(ReactFlowWorkspace, { ctx: kernel.ctx }));
    const toggle = within(container).getByRole('button', { name: '阶段泳道' });
    fireEvent.click(toggle);
    const item = (id: string) => kernel.state.getState().items.get(id)!;
    const lanes = container.querySelectorAll<HTMLElement>('[data-swimlane-stage]');
    const checkLayout = () => {
      const frame = computeCanvasSwimlaneFrame(kernel.state.getState().items, {
        '00 默认空白': lanes[0]!.dataset.swimlaneColumns === '2' ? 2 : 1,
      });
      for (const lane of frame.lanes) {
        const el = lanes[lane.index]!;
        expect(el.style.top).toBe('0px');
        expect(parseFloat(el.style.left)).toBe(lane.x - frame.x);
        if (lane.index) {
          const prev = frame.lanes[lane.index - 1]!;
          expect(lane.x - (prev.x + prev.width)).toBe(SWIMLANE_GAP);
        }
        for (const id of lane.itemIds) {
          const card = item(id);
          expect(card.position.x).toBeGreaterThanOrEqual(lane.x);
          expect(card.position.x + card.size.width).toBeLessThanOrEqual(lane.x + lane.width);
          expect(card.position.y).toBeGreaterThanOrEqual(lane.y + frame.headerHeight);
        }
      }
    };
    // A manually offset card must retain its relative position across reflows.
    act(() => {
      const { x, y } = item('other').position;
      kernel.ctx.emit('intent:move-items', { moves: [{ id: 'other', position: { x: x + 36, y: y + 23 } }] });
    });
    const ids = ['design', 'other', 'print'];
    const before = ids.map((id) => item(id).position);
    const firstWidth = parseFloat(lanes[0]!.style.width);
    const expectShift = (dx: number) => {
      checkLayout();
      expect(ids.map((id) => item(id).position)).toEqual(before.map(({ x, y }) => ({ x: x + dx, y })));
    };
    kernel.state.clearHistory();
    act(() => {
      kernel.state.commitGraph({ patches: [{
        id: 'folder', position: { x: 20, y: -40 }, size: { width: 810, height: 380 },
      }] });
    });
    const delta = parseFloat(lanes[0]!.style.width) - firstWidth;
    expect(delta).toBeGreaterThan(500);
    expectShift(delta);
    expect(kernel.state.getHistoryState().pastCount).toBe(1);
    act(() => { kernel.state.undo(); });
    expectShift(0);
    act(() => { kernel.state.redo(); });
    expectShift(delta);
    act(() => {
      kernel.state.enqueueTransientPatches([{ id: 'folder', size: { width: 160, height: 120 } }]);
      kernel.state.flush();
    });
    expectShift(0);
    expect(kernel.state.getHistoryState().pastCount).toBe(1);
    const columnsButton = within(lanes[0]!).getByRole('button', { name: /列数/ });
    fireEvent.click(columnsButton);
    const doubleDelta = parseFloat(lanes[0]!.style.width) - firstWidth;
    expect(doubleDelta).toBeGreaterThan(0);
    expectShift(doubleDelta);
    act(() => { kernel.state.undo(); });
    expectShift(0);
    act(() => { kernel.state.redo(); });
    expectShift(doubleDelta);
    fireEvent.click(columnsButton);
    expectShift(0);
    act(() => {
      kernel.ctx.emit('intent:resize-items', {
        resizes: [{ id: 'design', size: { width: 500, height: 180 } }],
      });
    });
    checkLayout();
    expect(item('design').position).toEqual(before[0]);
    expect(item('print').position.x).toBeGreaterThan(before[2]!.x);
    act(() => { kernel.state.commitGraph({ deletes: ['design'] }); });
    checkLayout();
    expect(item('print').position).toEqual(before[2]);
    fireEvent.click(toggle);
    act(() => {
      kernel.state.commitGraph({ patches: [{ id: 'folder', size: { width: 900, height: 80 } }] });
    });
    expect(item('other').position).toEqual(before[1]);
    kernel.dispose();
  });

  it('replaces generated stage groups without deleting linked groups or nesting cards', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureFolderContainerPlugin);
    await kernel.boot({ loadConfig: false });
    const group = makeItem('swimlane:01', { kind: 'group', metadata: { swimlane: true } });
    const linked = { ...group, id: 'swimlane:02' };
    const card = makeItem('card', { parentGroupId: group.id });
    const relation = makeRelation('edge', linked.id, card.id, 'link');
    kernel.state.commitGraph({
      upserts: [group, linked, card],
      relations: new Map([[relation.id, relation]]),
    });
    render(createElement(ReactFlowWorkspace, { ctx: kernel.ctx }));
    act(() => {
      kernel.ctx.emit('intent:apply-swimlanes', { canvasLayer: true });
    });
    const state = kernel.state.getState();
    expect(state.items.has(group.id)).toBe(false);
    expect(state.items.get(card.id)?.parentGroupId).toBeNull();
    expect(state.items.has(linked.id)).toBe(true);
    expect(state.relations.get(relation.id)).toEqual(relation);
    kernel.dispose();
  });

  it('renders 6-stage tracks as a dedicated canvas swimlane framework layer outside the node system', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureFolderContainerPlugin);
    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({
      upserts: [
        makeItem('brief', {
          kind: 'note',
          title: 'brief.md',
          metadata: { stage: '01 设计主题' },
        }),
        makeItem('refs', {
          kind: 'folder',
          title: '视觉参考',
          metadata: { stage: '02 延展设计', collapsed: true },
        }),
        makeItem('loose', {
          kind: 'file',
          title: 'loose.psd',
          metadata: {},
        }),
      ],
    });

    const { container } = render(createElement(ReactFlowWorkspace, { ctx: kernel.ctx }));
    expect(container.querySelector('[data-testid="track-board-overlay"]')).toBeNull();
    expect(container.querySelector('[data-testid="canvas-swimlane-layer"]')).toBeNull();

    const toggleBtn = within(container).getByRole('button', { name: '阶段泳道' });
    act(() => {
      fireEvent.click(toggleBtn);
    });

    // Rendered as a dedicated canvas swimlane framework layer (NOT as canvas nodes!).
    const swimlaneLayer = container.querySelector('[data-testid="canvas-swimlane-layer"]');
    expect(swimlaneLayer).not.toBeNull();
    const laneCols = container.querySelectorAll('[data-swimlane-stage]');
    expect(laneCols).toHaveLength(6);

    const afterShow = kernel.state.getState();
    // Zero fake swimlane group nodes added to CanvasState.items.
    expect(afterShow.items.size).toBe(3);
    expect(
      Array.from(afterShow.items.values()).filter((item) => item.metadata.swimlane === true),
    ).toHaveLength(0);
    // Items were arranged into their stage swimlane columns.
    const brief = afterShow.items.get('brief')!;
    const refs = afterShow.items.get('refs')!;
    const loose = afterShow.items.get('loose')!;
    expect(brief.position.x).toBeGreaterThan(loose.position.x);
    expect(refs.position.x).toBeGreaterThan(brief.position.x);

    // Double-column swimlane layout arranges two items side-by-side inside the lane.
    const doubleItems = new Map(afterShow.items);
    doubleItems.set(
      'brief-2',
      makeItem('brief-2', {
        kind: 'note',
        title: 'brief-2.md',
        metadata: { stage: '01 设计主题' },
      }),
    );
    const frame2 = computeCanvasSwimlaneFrame(doubleItems, { '01 设计主题': 2 });
    const patches2 = computeSwimlaneArrangePatches(doubleItems, frame2);
    const p1 = patches2.find((p) => p.id === 'brief');
    const p2 = patches2.find((p) => p.id === 'brief-2');
    expect(p1 && p2 ? p2.position.x : 0).toBeGreaterThan(p1?.position.x ?? 0);
    expect(p2?.position.y).toBe(p1?.position.y);

    // Clicking again hides the swimlane framework layer while leaving user items untouched.
    act(() => {
      fireEvent.click(toggleBtn);
    });
    expect(container.querySelector('[data-testid="canvas-swimlane-layer"]')).toBeNull();
    expect(kernel.state.getState().items.size).toBe(3);
    expect(kernel.state.getState().items.get('brief')?.metadata.stage).toBe('01 设计主题');

    const arrange = kernel.ui.getSnapshot().contextMenuItems.find(
      (slot) => slot.id === 'folder-container-apply-swimlanes',
    )!;
    act(() => arrange.onSelect([]));
    expect(kernel.state.getState().items.size).toBe(3);
    const liveLanes = container.querySelectorAll<HTMLElement>('[data-swimlane-stage]');
    expect(liveLanes).toHaveLength(6);
    expect(liveLanes[1]!.closest('.react-flow__viewport-portal')).not.toBeNull();
    const original = liveLanes[1]!.style.height;
    const neighbor = liveLanes[2]!.style.height;
    act(() => {
      fireEvent.click(within(liveLanes[1]!).getByRole('button', { name: /新建文件到/ }));
    });
    expect(parseFloat(liveLanes[1]!.style.height)).toBeGreaterThan(parseFloat(original));
    expect(liveLanes[2]!.style.height).toBe(neighbor);
    const added = Array.from(kernel.state.getState().selection)[0]!;
    act(() => {
      kernel.state.commitGraph({ deletes: [added] });
    });
    expect(liveLanes[1]!.style.height).toBe(original);

    kernel.dispose();
  });
});
