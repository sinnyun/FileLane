import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import {
  FolderContainerOverlay,
  featureFolderContainerPlugin,
} from '@plugins/feature-folder-container';
import {
  EMPTY_WORKSPACE_ACTIONS,
  SUBFOLDER_COLUMN_GAP,
  SUBFOLDER_ROW_GAP,
  WorkspaceActionsContext,
  buildCloseSubFolderPlan,
  buildOpenSubFolderPlan,
  computeSubfolderTreeLayout,
  getExpandedSubFolderKeys,
  toFlowNodes,
  withPreservedMeasured,
  type WorkspaceActions,
} from '@plugins/workspace-reactflow';
import { FolderNode } from '@plugins/workspace-reactflow/components/nodes/FolderNode';
import { FolderCapsule } from '@plugins/workspace-reactflow/components/nodes/FolderCapsule';
import {
  buildToggleFolderCapsulePlan,
  buildOpenSubfolderPathPlan,
  FOLDER_CAPSULE_SIZE,
} from '@plugins/workspace-reactflow/logic/subfolderFlow';
import type { CanvasItem, CanvasRelation } from '@shared/domain';

function makeItem(id: string, overrides?: Partial<CanvasItem>): CanvasItem {
  return {
    id,
    kind: 'folder',
    title: id,
    sourcePath: `/root/${id}`,
    archiveSource: null,
    mimeType: null,
    position: { x: 100, y: 200 },
    size: { width: 320, height: 210 },
    rotation: 0,
    zIndex: 0,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
    ...overrides,
  };
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function applyPlan(
  items: Map<string, CanvasItem>,
  plan: ReturnType<typeof buildOpenSubFolderPlan> | ReturnType<typeof buildCloseSubFolderPlan>,
): { items: Map<string, CanvasItem>; relations: Map<string, CanvasRelation> } {
  if (!plan) {
    throw new Error('Expected non-null plan');
  }
  const nextItems = new Map(items);
  if ('upserts' in plan) {
    for (const item of plan.upserts) {
      nextItems.set(item.id, item);
    }
  }
  for (const patch of plan.patches) {
    const prev = nextItems.get(patch.id);
    if (prev) {
      nextItems.set(patch.id, { ...prev, ...patch });
    }
  }
  if ('deletes' in plan) {
    for (const id of plan.deletes) {
      nextItems.delete(id);
    }
  }
  return { items: nextItems, relations: plan.relations };
}

describe('subfolder flowchart layout & plans', () => {
  it('materializes a nested sidebar path and compacts only its intermediate folders', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });
    try {
      const root = makeItem('root');
      const middle = makeItem('middle', { metadata: { lazyDirectory: true, collapsed: true } });
      const leaf = makeItem('leaf', { metadata: { lazyDirectory: true, collapsed: true } });
      kernel.state.commitGraph({ upserts: [root] });
      const state = kernel.state.getState();
      const plan = buildOpenSubfolderPathPlan(state.items, state.relations, [root, middle, leaf]);
      expect(plan?.targetId).toBe('leaf');
      expect(plan).not.toBeNull();
      kernel.state.commitGraph({
        upserts: plan!.upserts,
        patches: plan!.patches,
        relations: plan!.relations,
      });
      const next = kernel.state.getState();
      expect(next.items.get('middle')?.metadata.folderCapsule).toBe(true);
      expect(next.items.get('leaf')?.metadata.folderCapsule).not.toBe(true);
      expect(next.items.get('leaf')?.metadata.expandedFromFolderId).toBe('middle');
      expect(next.items.get('leaf')?.position.x).toBe(
        next.items.get('middle')!.position.x + FOLDER_CAPSULE_SIZE.width + SUBFOLDER_COLUMN_GAP,
      );
      expect(next.relations.size).toBe(2);
      const repeated = buildOpenSubfolderPathPlan(next.items, next.relations, [root, middle, leaf]);
      expect(repeated?.alreadyExpanded).toBe(true);
    } finally {
      kernel.dispose();
    }
  });
  it('compacts a middle folder without removing descendants or connections and restores its size', () => {
    const root = makeItem('root');
    const middle = makeItem('middle', { size: { width: 410, height: 280 } });
    const leaf = makeItem('leaf');
    let items = new Map([[root.id, root]]);
    let relations = new Map<string, CanvasRelation>();
    for (const [parent, child] of [
      ['root', middle],
      ['middle', leaf],
    ] as const) {
      const plan = buildOpenSubFolderPlan(items, relations, parent, child);
      const applied = applyPlan(items, plan);
      items = applied.items;
      relations = applied.relations;
    }
    const originalSize = items.get('middle')!.size;
    const applyPatches = (patches: ReturnType<typeof buildToggleFolderCapsulePlan>) => {
      const next = new Map(items);
      for (const patch of patches) {
        next.set(patch.id, { ...next.get(patch.id)!, ...patch });
      }
      items = next;
    };
    applyPatches(buildToggleFolderCapsulePlan(items, relations, 'middle'));
    expect(items.get('middle')?.size).toEqual(FOLDER_CAPSULE_SIZE);
    expect(items.get('middle')?.metadata.folderCapsule).toBe(true);
    expect(items.get('leaf')?.position.x).toBe(
      items.get('middle')!.position.x + FOLDER_CAPSULE_SIZE.width + SUBFOLDER_COLUMN_GAP,
    );
    expect(relations.size).toBe(2);
    applyPatches(buildToggleFolderCapsulePlan(items, relations, 'middle'));
    expect(items.get('middle')?.size).toEqual(originalSize);
    expect(items.get('middle')?.metadata.folderCapsule).toBe(false);
    expect(items.has('leaf')).toBe(true);
    expect(relations.size).toBe(2);
    expect(buildToggleFolderCapsulePlan(items, relations, 'missing')).toEqual([]);
  });

  it('restores the folder through the canvas state metadata merge', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });
    try {
      const folder = makeItem('folder', { size: { width: 420, height: 260 } });
      kernel.state.commitGraph({ upserts: [folder] });
      for (const compact of [true, false, true, false]) {
        const state = kernel.state.getState();
        kernel.state.commitGraph({
          patches: buildToggleFolderCapsulePlan(state.items, state.relations, folder.id),
        });
        const current = kernel.state.getState().items.get(folder.id)!;
        expect(current.metadata.folderCapsule).toBe(compact);
        expect(current.size).toEqual(compact ? FOLDER_CAPSULE_SIZE : folder.size);
      }
    } finally {
      kernel.dispose();
    }
  });

  it('offers capsule and restore controls', () => {
    const toggleFolderCapsule = vi.fn();
    const actions = { ...EMPTY_WORKSPACE_ACTIONS, toggleFolderCapsule };
    const folder = makeItem('middle');
    const wrap = (child: ReturnType<typeof createElement>) =>
      createElement(
        ReactFlowProvider,
        null,
        createElement(WorkspaceActionsContext.Provider, { value: actions }, child),
      );
    const full = render(wrap(createElement(FolderNode, { item: folder })));
    fireEvent.click(full.getByRole('button', { name: '折叠为胶囊 middle' }));
    expect(toggleFolderCapsule).toHaveBeenCalledWith('middle');
    full.unmount();
    const compact = render(
      wrap(
        createElement(FolderCapsule, {
          item: { ...folder, metadata: { folderCapsule: true } },
        }),
      ),
    );
    fireEvent.click(compact.getByRole('button', { name: '展开文件夹 middle' }));
    expect(toggleFolderCapsule).toHaveBeenCalledTimes(2);
  });

  it('places a single expanded subfolder directly to the right aligned with parent', () => {
    const parent = makeItem('root', {
      position: { x: 100, y: 200 },
      size: { width: 320, height: 210 },
    });
    const sub = makeItem('sub-a', { title: 'Sub A', sourcePath: '/root/sub-a' });
    const items = new Map<string, CanvasItem>([['root', parent]]);
    const relations = new Map<string, CanvasRelation>();

    const plan = buildOpenSubFolderPlan(items, relations, 'root', sub);
    expect(plan).not.toBeNull();
    expect(plan?.alreadyExpanded).toBe(false);
    expect(plan?.upserts).toHaveLength(1);
    const created = plan!.upserts[0]!;
    expect(created.position).toEqual({
      x: 100 + 320 + SUBFOLDER_COLUMN_GAP,
      y: 200,
    });
    expect(created.parentGroupId).toBeNull();
    expect(created.metadata.expandedSubfolder).toBe(true);
    expect(created.metadata.expandedFromFolderId).toBe('root');

    const edge = Array.from(plan!.relations.values())[0];
    expect(edge).toMatchObject({
      sourceId: 'root',
      targetId: 'sub-a',
      kind: 'contains',
      sourceHandle: 'out',
      targetHandle: 'in',
    });
  });

  it('fans out multiple sibling subfolders symmetrically without overlap while keeping root anchored', () => {
    let items = new Map<string, CanvasItem>([
      [
        'root',
        makeItem('root', { position: { x: 100, y: 200 }, size: { width: 320, height: 210 } }),
      ],
    ]);
    let relations = new Map<string, CanvasRelation>();

    for (const id of ['c1', 'c2', 'c3']) {
      const plan = buildOpenSubFolderPlan(items, relations, 'root', makeItem(id));
      ({ items, relations } = applyPlan(items, plan));
    }

    const root = items.get('root')!;
    const c1 = items.get('c1')!;
    const c2 = items.get('c2')!;
    const c3 = items.get('c3')!;

    expect(root.position).toEqual({ x: 100, y: 200 });
    expect(c1.position.x).toBe(100 + 320 + SUBFOLDER_COLUMN_GAP);
    expect(c2.position.x).toBe(c1.position.x);
    expect(c3.position.x).toBe(c1.position.x);
    expect(c2.position.y - (c1.position.y + c1.size.height)).toBe(SUBFOLDER_ROW_GAP);
    expect(c3.position.y - (c2.position.y + c2.size.height)).toBe(SUBFOLDER_ROW_GAP);
    // Middle sibling aligns with root's vertical position.
    expect(c2.position.y).toBe(root.position.y);
  });

  it('automatically avoids overlaps across multi-level recursive branches', () => {
    let items = new Map<string, CanvasItem>([
      [
        'root',
        makeItem('root', { position: { x: 100, y: 200 }, size: { width: 320, height: 210 } }),
      ],
    ]);
    let relations = new Map<string, CanvasRelation>();

    for (const [parentId, childId] of [
      ['root', 'c1'],
      ['root', 'c2'],
      ['c1', 'g1'],
      ['c1', 'g2'],
      ['c2', 'g3'],
    ] as const) {
      const plan = buildOpenSubFolderPlan(items, relations, parentId, makeItem(childId));
      ({ items, relations } = applyPlan(items, plan));
    }

    // Root stays anchored where the user placed it.
    expect(items.get('root')!.position).toEqual({ x: 100, y: 200 });

    // Every pair of nodes in the expanded tree must be strictly non-overlapping.
    const all = Array.from(items.values());
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        const a = { ...all[i]!.position, ...all[i]!.size };
        const b = { ...all[j]!.position, ...all[j]!.size };
        expect(rectsOverlap(a, b)).toBe(false);
      }
    }

    // Second-level grandchildren sit in column 2 to the right of column 1.
    const c1 = items.get('c1')!;
    const g1 = items.get('g1')!;
    const g2 = items.get('g2')!;
    const c2 = items.get('c2')!;
    expect(g1.position.x).toBe(c1.position.x + c1.size.width + SUBFOLDER_COLUMN_GAP);
    expect(g2.position.x).toBe(g1.position.x);
    expect(c2.position.y).toBeGreaterThanOrEqual(
      g2.position.y + g2.size.height + SUBFOLDER_ROW_GAP,
    );

    // Standalone computeSubfolderTreeLayout matches the exact placed positions.
    const recomputed = computeSubfolderTreeLayout(items, relations, 'g2');
    expect(recomputed.get('c2')).toEqual(c2.position);
  });

  it('is idempotent when double-clicking an already expanded subfolder and prevents cycles', () => {
    let items = new Map<string, CanvasItem>([['root', makeItem('root')]]);
    let relations = new Map<string, CanvasRelation>();

    const first = buildOpenSubFolderPlan(items, relations, 'root', makeItem('child'));
    ({ items, relations } = applyPlan(items, first));

    const second = buildOpenSubFolderPlan(items, relations, 'root', makeItem('child'));
    expect(second?.alreadyExpanded).toBe(true);
    expect(second?.upserts).toHaveLength(0);
    expect(relations.size).toBe(1);

    // Trying to expand root as a child of child must not create a cycle.
    const cycleAttempt = buildOpenSubFolderPlan(items, relations, 'child', items.get('root')!);
    expect(cycleAttempt?.alreadyExpanded).toBe(true);
    expect(cycleAttempt?.upserts).toHaveLength(0);
  });

  it('expands materialized virtual subfolders cleanly and restores them on close', () => {
    const items = new Map<string, CanvasItem>([
      ['root', makeItem('root', { metadata: { collapsed: true } })],
      [
        'nested',
        makeItem('nested', {
          title: 'Nested',
          parentGroupId: 'root',
          size: { width: 180, height: 90 },
          metadata: { manual: true },
        }),
      ],
      [
        'leaf',
        makeItem('leaf', {
          kind: 'file',
          title: 'spec.pdf',
          parentGroupId: 'nested',
          metadata: {},
        }),
      ],
    ]);
    const relations = new Map<string, CanvasRelation>();

    const openPlan = buildOpenSubFolderPlan(items, relations, 'root', items.get('nested')!);
    const opened = applyPlan(items, openPlan);

    const nestedAfter = opened.items.get('nested')!;
    expect(nestedAfter.parentGroupId).toBeNull();
    expect(nestedAfter.metadata.collapsed).toBe(true);
    expect(nestedAfter.metadata.originalParentGroupId).toBe('root');
    expect(nestedAfter.size.width).toBeGreaterThanOrEqual(320);
    expect(nestedAfter.size.height).toBeGreaterThanOrEqual(210);

    // Parent keeps nested inside its childPreviews and marks it in expandedChildKeys.
    const keys = getExpandedSubFolderKeys(opened.items, opened.relations);
    expect(keys.get('root')).toContain('nested');
    expect(keys.get('root')).toContain('/root/nested');

    const expand = () => {};
    const nodes = toFlowNodes(opened.items, new Set(), expand, { relations: opened.relations });
    const rootNode = nodes.find((n) => n.id === 'root');
    expect(rootNode?.data.expandedChildKeys).toContain('nested');
    expect(rootNode?.data.childPreviews?.some((p) => p.id === 'nested')).toBe(true);

    // withPreservedMeasured keeps data identity when unchanged.
    const nodesAgain = withPreservedMeasured(
      nodes,
      toFlowNodes(opened.items, new Set(), expand, { relations: opened.relations }),
    );
    expect(nodesAgain.find((n) => n.id === 'root')?.data).toBe(rootNode?.data);

    // Closing restores nested back inside root and removes the spawned edge.
    const closePlan = buildCloseSubFolderPlan(opened.items, opened.relations, 'nested');
    const closed = applyPlan(opened.items, closePlan);
    expect(closed.items.get('nested')?.parentGroupId).toBe('root');
    expect(closed.items.get('nested')?.metadata.expandedSubfolder).toBeUndefined();
    expect(closed.relations.size).toBe(0);
  });

  it('closes lazy subfolder branches cascadingly and reflows remaining siblings', () => {
    let items = new Map<string, CanvasItem>([
      ['root', makeItem('root', { position: { x: 100, y: 200 } })],
    ]);
    let relations = new Map<string, CanvasRelation>();

    for (const [parentId, childId] of [
      ['root', 'c1'],
      ['root', 'c2'],
      ['c1', 'g1'],
    ] as const) {
      const plan = buildOpenSubFolderPlan(items, relations, parentId, makeItem(childId));
      ({ items, relations } = applyPlan(items, plan));
    }

    const closePlan = buildCloseSubFolderPlan(items, relations, 'c1');
    const closed = applyPlan(items, closePlan);
    expect(closed.items.has('c1')).toBe(false);
    expect(closed.items.has('g1')).toBe(false);
    expect(closed.items.has('c2')).toBe(true);
    // Remaining single sibling c2 snaps back to align vertically with root.
    expect(closed.items.get('c2')!.position.y).toBe(200);
    expect(closed.relations.size).toBe(1);
  });
});

describe('FolderNode unified cards & removed full-expand UI', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders subfolders directly as file cards and opens connected node on double-click', () => {
    const openSubFolderNode = vi.fn();
    const openLightbox = vi.fn();
    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      openSubFolderNode,
      openLightbox,
    };

    const folder = makeItem('root', {
      title: '素材库',
      sourcePath: null,
      metadata: { collapsed: true },
    });
    const fileChild = makeItem('f1', {
      kind: 'file',
      title: '设计稿.psd',
      sourcePath: '/root/设计稿.psd',
      parentGroupId: 'root',
    });
    const subChild = makeItem('sub-1', {
      kind: 'folder',
      title: '参考图',
      sourcePath: '/root/参考图',
      parentGroupId: 'root',
    });

    const { container } = render(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          WorkspaceActionsContext.Provider,
          { value: actions },
          createElement(FolderNode, {
            item: folder,
            selected: true,
            childCount: 2,
            childPreviews: [fileChild, subChild],
            expandedChildKeys: [],
          }),
        ),
      ),
    );

    // Subfolder renders in the same `.fl-rf-folder-grid` as regular file cards.
    expect(container.querySelector('.fl-rf-folder-subfolders')).toBeNull();
    expect(container.querySelector('.fl-rf-subfolder-card')).toBeNull();
    const tiles = container.querySelectorAll('.fl-rf-folder-grid .fl-rf-folder-tile');
    expect(tiles).toHaveLength(2);
    // Selected folder exposes NodeResizer controls to adjust its display area.
    expect(container.querySelectorAll('.fl-rf-folder-resizer-handle').length).toBeGreaterThan(0);

    // Old full-expand / collapse button and "已折叠" badge are gone.
    expect(container.querySelector('.fl-rf-collapsed-badge')).toBeNull();
    expect(container.textContent).not.toContain('已折叠');

    // Double-clicking the subfolder tile calls openSubFolderNode.
    const subTile = container.querySelector('[data-child-kind="folder"]');
    expect(subTile).not.toBeNull();
    fireEvent.doubleClick(subTile!);
    expect(openSubFolderNode).toHaveBeenCalledTimes(1);
    expect(openSubFolderNode).toHaveBeenCalledWith('root', subChild);

    // Double-clicking a file tile opens Lightbox.
    const fileTile = container.querySelector('[data-child-kind="file"]');
    expect(fileTile).not.toBeNull();
    fireEvent.doubleClick(fileTile!);
    expect(openLightbox).toHaveBeenCalledTimes(1);
    expect(openLightbox).toHaveBeenCalledWith(fileChild);
  });

  it('hides folder items from FolderContainerOverlay while keeping collapsed group containers', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureFolderContainerPlugin);
    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({
      upserts: [
        makeItem('folder-1', { kind: 'folder', title: 'Folder', metadata: { collapsed: true } }),
        makeItem('folder-child', { kind: 'file', parentGroupId: 'folder-1' }),
        makeItem('group-1', { kind: 'group', title: 'Group', metadata: { collapsed: true } }),
        makeItem('group-child', { kind: 'file', parentGroupId: 'group-1' }),
      ],
    });

    const { container } = render(createElement(FolderContainerOverlay, { ctx: kernel.ctx }));
    expect(container.textContent).toContain('Group');
    expect(container.textContent).not.toContain('Folder');

    kernel.dispose();
  });

  it('requests and renders thumbnails for materialized folder child images lacking displayUrl', () => {
    const requestFolderThumbnails = vi.fn();
    const cachedUrl = 'blob:http://localhost/thumb-1';
    const thumbMap = new Map<string, string>([['img-cached', cachedUrl]]);
    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      requestFolderThumbnails,
      getLazyThumbMap: () => thumbMap,
    };

    const folder = makeItem('mat-folder', {
      title: '素材目录',
      sourcePath: null,
      metadata: { collapsed: true },
    });
    const imgMissing = makeItem('img-missing', {
      kind: 'image',
      title: 'raw.png',
      sourcePath: '/photos/raw.png',
      parentGroupId: 'mat-folder',
      displayUrl: null,
    });
    const imgCached = makeItem('img-cached', {
      kind: 'image',
      title: 'cached.png',
      sourcePath: '/photos/cached.png',
      parentGroupId: 'mat-folder',
      displayUrl: null,
    });

    const { container } = render(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          WorkspaceActionsContext.Provider,
          { value: actions },
          createElement(FolderNode, {
            item: folder,
            childCount: 2,
            childPreviews: [imgMissing, imgCached],
          }),
        ),
      ),
    );

    expect(requestFolderThumbnails).toHaveBeenCalled();
    const imgEl = container.querySelector('img[alt="cached.png"]');
    expect(imgEl?.getAttribute('src')).toBe(cachedUrl);
  });

  it('starts pointer-event child drag when pressing a file card inside FolderNode', () => {
    const startChildDrag = vi.fn();
    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      startChildDrag,
    };
    const folder = makeItem('drag-folder', {
      title: '素材库',
      sourcePath: null,
      metadata: { collapsed: true },
    });
    const fileChild = makeItem('drag-file', {
      kind: 'file',
      title: 'logo.ai',
      sourcePath: '/photos/logo.ai',
      parentGroupId: 'drag-folder',
    });

    const { container } = render(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          WorkspaceActionsContext.Provider,
          { value: actions },
          createElement(FolderNode, {
            item: folder,
            childCount: 1,
            childPreviews: [fileChild],
          }),
        ),
      ),
    );

    const tile = container.querySelector('[data-child-kind="file"]');
    expect(tile).not.toBeNull();
    // Should not rely on native HTML5 draggable (which gets swallowed in WebView2/Tauri).
    expect(tile?.getAttribute('draggable')).toBeNull();
    fireEvent.pointerDown(tile!, { button: 0, clientX: 100, clientY: 100 });
    expect(startChildDrag).toHaveBeenCalledTimes(1);
    expect(startChildDrag.mock.calls[0]?.[0]).toBe('drag-folder');
    expect(startChildDrag.mock.calls[0]?.[1]).toEqual(fileChild);
  });

  it('virtualizes all materialized folder children beyond 24 items inside FolderNode', () => {
    const allChildren: CanvasItem[] = Array.from({ length: 120 }, (_, idx) =>
      makeItem(`item-${idx}`, {
        kind: 'file',
        title: `file-${idx}.pdf`,
        sourcePath: `/big/file-${idx}.pdf`,
        parentGroupId: 'big-folder',
      }),
    );
    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      getChildItems: () => allChildren,
    };
    const folder = makeItem('big-folder', {
      title: '大目录',
      sourcePath: null,
      metadata: { collapsed: true },
    });

    const { container } = render(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          WorkspaceActionsContext.Provider,
          { value: actions },
          createElement(FolderNode, {
            item: folder,
            childCount: 120,
            childPreviews: allChildren.slice(0, 24),
          }),
        ),
      ),
    );

    // Virtual scroller mounts ONLY a bounded visible slice (never all 120 DOM nodes).
    const mountedTiles = container.querySelectorAll(
      '.fl-rf-folder-grid--virtual .fl-rf-folder-tile',
    );
    expect(mountedTiles.length).toBeGreaterThan(0);
    expect(mountedTiles.length).toBeLessThan(120);
    // Total scrollable height reflects ALL 120 items (40 rows @ 3 cols).
    const spacer = container.querySelector(
      '.fl-rf-folder-grid--virtual > div',
    ) as HTMLElement | null;
    expect(spacer).not.toBeNull();
    expect(parseFloat(spacer?.style.height || '0')).toBeGreaterThan(3000);
    // Dynamic footer reflects remaining unshown count outside current viewport.
    expect(container.querySelector('.fl-rf-folder-more-btn')?.textContent).toContain(
      '当前视野外还有',
    );
  });
});
