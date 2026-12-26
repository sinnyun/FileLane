import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ReactFlow, ReactFlowProvider } from '@xyflow/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import {
  EMPTY_WORKSPACE_ACTIONS,
  WorkspaceActionsContext,
} from '@plugins/workspace-reactflow';
import {
  buildBottomLineageSnapshot,
  deriveDirectoryPairs,
} from '@plugins/feature-lineage-tracker';
import {
  buildWireDroppedItem,
  getInteractionProfile,
  getWireDropCandidates,
} from '@plugins/feature-canvas-profile';
import {
  clampDirectorySize,
  computeCollisionAvoidancePatches,
  computeDirectoryScrollInfo,
  getDirectorySizeForCount,
  getDirectoryTier,
  isDirectoryAutoSized,
  planAutoSizeAction,
  readDirectorySizePolicy,
} from '@plugins/feature-folder-container';
import { NODE_TYPES } from '@plugins/workspace-reactflow/components/workspaceHelpers';

function makeItem(partial: Partial<CanvasItem> & { id: string; kind: CanvasItem['kind'] }): CanvasItem {
  return {
    title: partial.id,
    sourcePath: null,
    archiveSource: null,
    mimeType: null,
    position: { x: 0, y: 0 },
    size: { width: 200, height: 120 },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
    ...partial,
  };
}

describe('directorySize smart tiers & collision avoidance', () => {
  it('matches exact Arklane tier dimensions and scroll cutoff at 20 items', () => {
    const cases: Array<[number, number, number, number, number, boolean]> = [
      [0, 0, 0, 200, 100, false],
      [1, 1, 1, 180, 180, false],
      [2, 2, 1, 240, 180, false],
      [3, 2, 2, 240, 280, false],
      [4, 2, 2, 240, 280, false],
      [5, 3, 2, 340, 280, false],
      [6, 3, 2, 340, 280, false],
      [7, 3, 3, 340, 390, false],
      [9, 3, 3, 340, 390, false],
      [10, 4, 3, 450, 390, false],
      [12, 4, 3, 450, 390, false],
      [13, 4, 4, 450, 500, false],
      [16, 4, 4, 450, 500, false],
      [17, 5, 4, 560, 500, false],
      [20, 5, 4, 560, 500, false],
      [21, 5, 4, 560, 500, true],
      [120, 5, 4, 560, 500, true],
    ];

    for (const [count, cols, rows, w, h, scrolls] of cases) {
      const tier = getDirectoryTier(count);
      expect(tier, `count=${count}`).toEqual({
        columns: cols,
        rows,
        width: w,
        height: h,
        scrolls,
      });
      expect(getDirectorySizeForCount(count)).toEqual({ width: w, height: h });
    }
  });

  it('clamps non-finite and out-of-range sizes safely', () => {
    expect(clampDirectorySize({ width: 50, height: 20 })).toEqual({ width: 180, height: 100 });
    expect(clampDirectorySize({ width: 999, height: 999 })).toEqual({ width: 560, height: 500 });
    expect(clampDirectorySize({ width: Number.NaN, height: Number.POSITIVE_INFINITY })).toEqual({
      width: 200,
      height: 100,
    });
  });

  it('reads size policy with backward-compatible preserve default', () => {
    expect(readDirectorySizePolicy(undefined)).toBe('preserve');
    expect(readDirectorySizePolicy({})).toBe('preserve');
    expect(readDirectorySizePolicy({ sizePolicy: 'auto' })).toBe('auto');
    expect(readDirectorySizePolicy({ sizePolicy: 'manual' })).toBe('manual');
    expect(isDirectoryAutoSized({ sizePolicy: 'auto' })).toBe(true);
    expect(isDirectoryAutoSized({ sizePolicy: 'manual' })).toBe(false);
  });

  it('plans auto-size action: apply growth immediately, defer shrink, noop equal', () => {
    expect(planAutoSizeAction(null, { width: 240, height: 180 })).toBe('apply');
    expect(planAutoSizeAction({ width: 240, height: 180 }, { width: 240, height: 180 })).toBe('noop');
    expect(planAutoSizeAction({ width: 240, height: 180 }, { width: 340, height: 280 })).toBe('apply');
    expect(planAutoSizeAction({ width: 450, height: 500 }, { width: 240, height: 180 })).toBe('defer-shrink');
  });

  it('computes scroll remaining count and atEnd state accurately', () => {
    const infoStart = computeDirectoryScrollInfo(30, 5, 92, 8, 392, 0);
    expect(infoStart.visibleRows).toBe(4);
    expect(infoStart.lastVisibleIndex).toBe(20);
    expect(infoStart.remaining).toBe(10);
    expect(infoStart.atEnd).toBe(false);

    const infoEnd = computeDirectoryScrollInfo(30, 5, 92, 8, 392, infoStart.maxScroll);
    expect(infoEnd.remaining).toBe(0);
    expect(infoEnd.atEnd).toBe(true);
  });

  it('pushes overlapping unlocked neighbors by 24px gap along minimum displacement axis and skips locked items and children', () => {
    const items = new Map<string, CanvasItem>([
      ['folder', makeItem({ id: 'folder', kind: 'folder', position: { x: 0, y: 0 }, size: { width: 200, height: 100 } })],
      ['rightNeighbor', makeItem({ id: 'rightNeighbor', kind: 'note', position: { x: 420, y: 160 }, size: { width: 120, height: 80 } })],
      ['topNeighbor', makeItem({ id: 'topNeighbor', kind: 'note', position: { x: 300, y: 20 }, size: { width: 120, height: 80 } })],
      ['locked', makeItem({ id: 'locked', kind: 'note', position: { x: 300, y: 120 }, size: { width: 120, height: 80 }, metadata: { locked: true } })],
      ['child', makeItem({ id: 'child', kind: 'file', parentGroupId: 'folder', position: { x: 40, y: 40 }, size: { width: 80, height: 80 } })],
    ]);

    const patches = computeCollisionAvoidancePatches(
      items,
      'folder',
      { x: 0, y: 0 },
      { width: 450, height: 390 },
      24,
    );
    expect(patches).toHaveLength(2);
    const byId = new Map(patches.map((p) => [p.id, p.position]));
    expect(byId.get('rightNeighbor')).toEqual({ x: 474, y: 160 });
    expect(byId.get('topNeighbor')).toEqual({ x: 300, y: -104 });
    expect(byId.has('locked')).toBe(false);
    expect(byId.has('child')).toBe(false);
  });
});

describe('interaction profiles & wire-drop candidates', () => {
  it('provides distinct defaults for spatial, mindmap, workflow, and relation profiles', () => {
    expect(getInteractionProfile('spatial').defaultRelationKind).toBe('link');
    expect(getInteractionProfile('mindmap').defaultRelationKind).toBe('contains');
    expect(getInteractionProfile('workflow').defaultRelationKind).toBe('derived');
    expect(getInteractionProfile('relation').defaultRelationKind).toBe('reference');
    expect(getInteractionProfile('unknown').id).toBe('spatial');
  });

  it('orders and filters wire-drop candidates and marks folders as auto-sized', () => {
    const workflow = getInteractionProfile('workflow');
    const all = getWireDropCandidates(workflow);
    expect(all.length).toBe(6);
    expect(all[0]!.recommended).toBe(true);

    const filtered = getWireDropCandidates(workflow, '文件夹');
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.kind).toBe('folder');

    const dropped = buildWireDroppedItem(filtered[0]!, { x: 400, y: 300 }, 5, {
      now: 1000,
      counter: 1,
    });
    expect(dropped.kind).toBe('folder');
    expect(dropped.size).toEqual({ width: 200, height: 100 });
    expect(dropped.metadata.sizePolicy).toBe('auto');
    expect(dropped.position).toEqual({ x: 300, y: 250 });
  });
});

describe('bottom lineage snapshot & directory pairs', () => {
  it('expands 1 hop by default, hides structural lines, and expands further hops explicitly', () => {
    const items = new Map<string, CanvasItem>([
      ['dA', makeItem({ id: 'dA', kind: 'folder', title: '设计' })],
      ['dB', makeItem({ id: 'dB', kind: 'folder', title: '制作' })],
      ['a', makeItem({ id: 'a', kind: 'image', title: '概念图', parentGroupId: 'dA' })],
      ['b', makeItem({ id: 'b', kind: 'file', title: '主稿', parentGroupId: 'dA' })],
      ['c', makeItem({ id: 'c', kind: 'file', title: '输出稿', parentGroupId: 'dB' })],
      ['d', makeItem({ id: 'd', kind: 'file', title: '归档包', parentGroupId: 'dB' })],
    ]);
    const relations = new Map<string, CanvasRelation>([
      ['r0', { id: 'r0', sourceId: 'dA', targetId: 'b', kind: 'contains', label: null }],
      ['r1', { id: 'r1', sourceId: 'a', targetId: 'b', kind: 'reference', label: '参考' }],
      ['r2', { id: 'r2', sourceId: 'b', targetId: 'c', kind: 'derived', label: '拆分' }],
      ['r3', { id: 'r3', sourceId: 'c', targetId: 'd', kind: 'derived', label: '打包' }],
    ]);

    const oneHop = buildBottomLineageSnapshot(items, relations, 'b');
    expect(oneHop.hiddenStructuralCount).toBe(1);
    expect(oneHop.nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'c']);
    expect(oneHop.columns.map((col) => col.hop)).toEqual([-1, 0, 1]);

    const cNode = oneHop.nodes.find((n) => n.id === 'c');
    expect(cNode?.hasMoreNeighbors).toBe(true);

    const expanded = buildBottomLineageSnapshot(items, relations, 'b', {
      expandedBranches: new Set(['c']),
    });
    expect(expanded.nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(expanded.columns.map((col) => col.hop)).toEqual([-1, 0, 1, 2]);

    const fullWithStructural = buildBottomLineageSnapshot(items, relations, 'b', {
      showStructural: true,
      expandAll: true,
    });
    expect(fullWithStructural.hiddenStructuralCount).toBe(0);
    expect(fullWithStructural.nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'c', 'd', 'dA']);
    expect(fullWithStructural.columns.map((col) => col.hop)).toEqual([-1, 0, 1, 2]);
  });

  it('aggregates cross-directory file pairs while excluding structural and same-folder edges', () => {
    const items = new Map<string, CanvasItem>([
      ['d1', makeItem({ id: 'd1', kind: 'folder', title: '设计' })],
      ['d2', makeItem({ id: 'd2', kind: 'folder', title: '制作' })],
      ['f1', makeItem({ id: 'f1', kind: 'file', title: '海报A', parentGroupId: 'd1' })],
      ['f2', makeItem({ id: 'f2', kind: 'file', title: '海报A-备注', parentGroupId: 'd1' })],
      ['f3', makeItem({ id: 'f3', kind: 'file', title: '喷绘A', parentGroupId: 'd2' })],
      ['f4', makeItem({ id: 'f4', kind: 'file', title: 'KT板A', parentGroupId: 'd2' })],
    ]);
    const relations = new Map<string, CanvasRelation>([
      ['s1', { id: 's1', sourceId: 'd1', targetId: 'f1', kind: 'contains', label: null }],
      ['same', { id: 'same', sourceId: 'f1', targetId: 'f2', kind: 'link', label: '同目录' }],
      ['p1', { id: 'p1', sourceId: 'f1', targetId: 'f3', kind: 'derived', label: '拆分' }],
      ['p2', { id: 'p2', sourceId: 'f1', targetId: 'f4', kind: 'derived', label: '拆分' }],
    ]);

    const groups = deriveDirectoryPairs(items, relations);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.sourceDirLabel).toBe('设计');
    expect(groups[0]!.targetDirLabel).toBe('制作');
    expect(groups[0]!.pairs).toHaveLength(2);
  });
});

describe('VersionStackCard interaction matches ImageNode', () => {
  afterEach(() => {
    cleanup();
  });

  it('does not open quick peek on card click, opens lightbox on double-click, and opens version picker only from toolbar button', () => {
    const openQuickPeek = vi.fn();
    const openLightbox = vi.fn();
    const actions = { ...EMPTY_WORKSPACE_ACTIONS, openQuickPeek, openLightbox };
    const stackItem = makeItem({
      id: 'vstack-1',
      kind: 'image',
      title: '主视觉_合并版本.psd',
      displayUrl: 'https://example.com/v2.png',
      metadata: {
        cardType: 'versionStack',
        activeVersionId: 'v2',
        versions: JSON.stringify([
          { id: 'v1', label: 'v1', color: '#334155' },
          { id: 'v2', label: 'v2', color: '#004369', url: 'https://example.com/v2.png' },
        ]),
      },
    });

    const flowNode = {
      id: stackItem.id,
      type: 'canvasItem',
      position: stackItem.position,
      width: stackItem.size.width,
      height: stackItem.size.height,
      measured: stackItem.size,
      selected: true,
      data: {
        item: stackItem,
        onExpandArchive: vi.fn(),
      },
    };

    const { container, getByRole } = render(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          WorkspaceActionsContext.Provider,
          { value: actions },
          createElement(ReactFlow, {
            nodes: [flowNode],
            edges: [],
            nodeTypes: NODE_TYPES,
          }),
        ),
      ),
    );

    const cardBody = container.querySelector('.fl-rf-vstack') as HTMLElement;
    expect(cardBody).not.toBeNull();

    // Single click on card body should NOT open quick peek (behaves like ImageNode).
    fireEvent.click(cardBody);
    expect(openQuickPeek).not.toHaveBeenCalled();

    // Double-click on card body opens Lightbox with active cover URL.
    fireEvent.doubleClick(cardBody);
    expect(openLightbox).toHaveBeenCalledTimes(1);
    expect(openLightbox).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'vstack-1', displayUrl: 'https://example.com/v2.png' }),
    );

    // Clicking the toolbar 版本 button opens QuickPeekPopover in version mode.
    const versionBtn = getByRole('button', { name: '选择版本 主视觉_合并版本.psd' });
    fireEvent.click(versionBtn);
    expect(openQuickPeek).toHaveBeenCalledTimes(1);
    expect(openQuickPeek).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'vstack-1', mode: 'version' }),
    );
  });
});
