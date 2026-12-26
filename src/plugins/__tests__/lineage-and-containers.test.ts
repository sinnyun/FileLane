import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { featureFileRelationCardPlugin, validateFieldConnection } from '@plugins/feature-file-relation-card';
import {
  collectAncestors,
  collectDescendants,
  computeLineageState,
  featureLineageTrackerPlugin,
  getLineageState,
  getNodeOpacity,
  LineageOverlay,
} from '@plugins/feature-lineage-tracker';
import {
  computeCollapsedInfo,
  computeHiddenIds,
  computeProxiedRelations,
  computeSwimlaneLayout,
  featureFolderContainerPlugin,
  getFolderContainerApi,
  SWIMLANE_GROUP_PREFIX,
} from '@plugins/feature-folder-container';
import type { CanvasItem, CanvasRelation } from '@shared/domain';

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

function makeRel(id: string, sourceId: string, targetId: string): CanvasRelation {
  return { id, sourceId, targetId, kind: 'derived', label: null };
}

describe('feature-lineage-tracker', () => {
  afterEach(() => {
    cleanup();
  });

  it('collects transitive ancestors and descendants across a diamond graph', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const items = new Map<string, CanvasItem>(ids.map((id) => [id, makeItem(id)]));
    const relations = new Map<string, CanvasRelation>([
      ['r1', makeRel('r1', 'a', 'b')],
      ['r2', makeRel('r2', 'a', 'c')],
      ['r3', makeRel('r3', 'b', 'd')],
      ['r4', makeRel('r4', 'c', 'd')],
      ['r5', makeRel('r5', 'd', 'e')],
    ]);

    const ancestors = collectAncestors(items, relations, ['d']);
    expect(ancestors.nodeIds.sort()).toEqual(['a', 'b', 'c']);
    expect(ancestors.relationIds.sort()).toEqual(['r1', 'r2', 'r3', 'r4']);

    const descendants = collectDescendants(items, relations, ['a']);
    expect(descendants.nodeIds.sort()).toEqual(['b', 'c', 'd', 'e']);
    expect(descendants.relationIds.sort()).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
  });

  it('computes lineage roles, highlights the chain and dims unrelated nodes', () => {
    const ids = ['a', 'b', 'c', 'd', 'unrelated'];
    const items = new Map<string, CanvasItem>(ids.map((id) => [id, makeItem(id)]));
    const relations = new Map<string, CanvasRelation>([
      ['r1', makeRel('r1', 'a', 'b')],
      ['r2', makeRel('r2', 'b', 'c')],
      ['r3', makeRel('r3', 'c', 'd')],
    ]);

    const state = computeLineageState(items, relations, ['b']);
    expect(state.active).toBe(true);
    expect(state.ancestorIds).toEqual(['a']);
    expect(state.descendantIds.sort()).toEqual(['c', 'd']);
    expect(state.nodeRoles.get('a')).toBe('source');
    expect(state.nodeRoles.get('b')).toBe('selected');
    expect(state.nodeRoles.get('c')).toBe('target');
    expect(state.nodeRoles.get('d')).toBe('target');
    expect(state.nodeRoles.get('unrelated')).toBe('dimmed');
    expect(state.relationRoles.get('r1')).toBe('upstream');
    expect(state.relationRoles.get('r2')).toBe('downstream');
    expect(getNodeOpacity('dimmed')).toBeLessThan(1);
    expect(getNodeOpacity('selected')).toBe(1);
  });

  it('reacts to selection changes, emits lineage:changed and cleans up on disable', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureLineageTrackerPlugin);
    await kernel.boot({ loadConfig: false });

    const events: Array<{
      selectedIds: string[];
      ancestorIds: string[];
      descendantIds: string[];
      nodes: Array<{ id: string; role: string; opacity: number }>;
    }> = [];
    kernel.ctx.on('lineage:changed', (payload) => {
      events.push({
        selectedIds: payload.selectedIds,
        ancestorIds: payload.ancestorIds,
        descendantIds: payload.descendantIds,
        nodes: payload.nodes,
      });
    });

    const items = ['a', 'b', 'c', 'z'].map((id) => makeItem(id));
    kernel.state.commitGraph({
      upserts: items,
      relations: new Map<string, CanvasRelation>([
        ['r1', makeRel('r1', 'a', 'b')],
        ['r2', makeRel('r2', 'b', 'c')],
      ]),
    });
    kernel.state.setSelection(['b']);

    const state = getLineageState(kernel.ctx);
    expect(state.active).toBe(true);
    expect(state.ancestorIds).toEqual(['a']);
    expect(state.descendantIds).toEqual(['c']);
    expect(events.length).toBeGreaterThan(0);
    expect(events[events.length - 1]?.ancestorIds).toEqual(['a']);
    expect(events[events.length - 1]?.nodes.find((n) => n.id === 'z')?.opacity).toBeLessThan(1);

    // Selecting nothing deactivates the highlight.
    kernel.state.setSelection([]);
    expect(getLineageState(kernel.ctx).active).toBe(false);

    // Overlay renders when lineage is active.
    kernel.state.setSelection(['b']);
    render(createElement(LineageOverlay, { ctx: kernel.ctx }));
    expect(screen.getByTestId('lineage-overlay')).toBeInTheDocument();
    expect(screen.getByText('上游 1')).toBeInTheDocument();
    expect(screen.getByText('下游 1')).toBeInTheDocument();

    // Disabling the plugin removes its overlay slot and resets state.
    expect(await kernel.disablePlugin('feature-lineage-tracker')).toBe(true);
    expect(kernel.ui.getSnapshot().canvasOverlays).toEqual([]);
    cleanup();
    kernel.dispose();
  });

  it('skips redundant lineage:changed emissions when selection is empty during item updates', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureLineageTrackerPlugin);
    await kernel.boot({ loadConfig: false });

    let emitCount = 0;
    kernel.ctx.on('lineage:changed', () => {
      emitCount += 1;
    });

    kernel.state.enqueueUpserts([makeItem('n1'), makeItem('n2')]);
    kernel.state.flush();
    kernel.state.enqueuePatches([{ id: 'n1', title: 'renamed.png' }]);
    kernel.state.flush();

    expect(emitCount).toBe(0);
    kernel.dispose();
  });
});

describe('feature-folder-container', () => {
  it('collapses descendants, proxies cross-boundary relations and hides internal ones', () => {
    const items = new Map<string, CanvasItem>([
      ['folder', makeItem('folder', { kind: 'folder', title: 'References' })],
      ['child1', makeItem('child1', { parentGroupId: 'folder', position: { x: 20, y: 20 } })],
      ['child2', makeItem('child2', { parentGroupId: 'folder', position: { x: 220, y: 20 } })],
      ['nested', makeItem('nested', { kind: 'group', parentGroupId: 'folder' })],
      ['leaf', makeItem('leaf', { parentGroupId: 'nested', position: { x: 40, y: 160 } })],
      ['outside', makeItem('outside', { position: { x: 600, y: 0 } })],
    ]);
    const relations = new Map<string, CanvasRelation>([
      ['internal', makeRel('internal', 'child1', 'child2')],
      ['outgoing', makeRel('outgoing', 'child1', 'outside')],
      ['incoming', makeRel('incoming', 'outside', 'leaf')],
    ]);

    const collapsed = new Set(['folder']);
    const hidden = computeHiddenIds(items, collapsed);
    expect([...hidden].sort()).toEqual(['child1', 'child2', 'leaf', 'nested']);

    const proxied = computeProxiedRelations(items, relations, collapsed);
    const ids = proxied.map((rel) => rel.id).sort();
    // internal edge dropped; outgoing/incoming redirected to folder.
    expect(ids).toEqual(['incoming', 'outgoing']);
    const outgoing = proxied.find((rel) => rel.id === 'outgoing');
    expect(outgoing?.sourceId).toBe('folder');
    expect(outgoing?.sourceProxied).toBe(true);
    expect(outgoing?.targetId).toBe('outside');
    const incoming = proxied.find((rel) => rel.id === 'incoming');
    expect(incoming?.targetId).toBe('folder');
    expect(incoming?.targetProxied).toBe(true);

    const info = computeCollapsedInfo(items, collapsed).get('folder');
    expect(info?.hiddenCount).toBe(4);
    // bounds cover container + all descendants (leaf at y=160 with height 120)
    expect(info?.bounds.x).toBe(0);
    expect(info?.bounds.y).toBe(0);
    expect(info?.bounds.width).toBe(380);
    expect(info?.bounds.height).toBe(280);
  });

  it('toggle() persists collapsed metadata as an undoable patch and emits folder-container:changed', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureFolderContainerPlugin);
    await kernel.boot({ loadConfig: false });

    const events: Array<{ collapsedIds: string[]; changedId: string | null }> = [];
    kernel.ctx.on('folder-container:changed', (payload) => {
      events.push(payload);
    });

    kernel.state.commitGraph({
      upserts: [
        makeItem('folder', { kind: 'folder', title: 'Photos' }),
        makeItem('child', { parentGroupId: 'folder', position: { x: 16, y: 16 } }),
      ],
    });

    const api = getFolderContainerApi(kernel.ctx);
    expect(api).toBeDefined();
    expect(api?.isCollapsed('folder')).toBe(false);

    expect(api?.toggle('folder')).toBe(true);
    expect(api?.isCollapsed('folder')).toBe(true);
    expect(api?.getHiddenIds().has('child')).toBe(true);
    expect(events[events.length - 1]?.changedId).toBe('folder');
    expect(events[events.length - 1]?.collapsedIds).toEqual(['folder']);

    // Collapse metadata change is undoable.
    expect(kernel.state.undo()).toBe(true);
    expect(kernel.state.getState().items.get('folder')?.metadata.collapsed).toBeUndefined();
    expect(kernel.state.redo()).toBe(true);
    expect(kernel.state.getState().items.get('folder')?.metadata.collapsed).toBe(true);

    // intent listener toggles collapse back.
    kernel.ctx.emit('intent:toggle-folder-collapse', { itemId: 'folder' });
    expect(api?.isCollapsed('folder')).toBe(false);

    // Non-container items cannot be collapsed.
    kernel.state.commitGraph({ upserts: [makeItem('plain')] });
    expect(api?.toggle('plain')).toBe(false);

    kernel.dispose();
  });

  it('arranges staged items into swimlane tracks via intent and removes stale tracks', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureFolderContainerPlugin);
    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({
      upserts: [
        makeItem('a', { title: 'a', size: { width: 100, height: 80 }, metadata: { stage: 'Draft' } }),
        makeItem('b', { title: 'b', size: { width: 100, height: 80 }, metadata: { stage: 'Draft' } }),
        makeItem('c', { title: 'c', size: { width: 120, height: 90 }, metadata: { stage: 'Final' } }),
        makeItem('d', { title: 'd', size: { width: 80, height: 60 }, metadata: {} }),
      ],
    });

    kernel.ctx.emit('intent:apply-swimlanes', { orientation: 'horizontal' });

    const state = kernel.state.getState();
    const lanes = Array.from(state.items.values()).filter(
      (item) => item.kind === 'group' && item.metadata.swimlane === true,
    );
    expect(lanes.map((lane) => lane.title)).toEqual(['Draft', 'Final', 'Unassigned']);
    expect(lanes.map((lane) => lane.id)).toEqual([
      `${SWIMLANE_GROUP_PREFIX}Draft`,
      `${SWIMLANE_GROUP_PREFIX}Final`,
      `${SWIMLANE_GROUP_PREFIX}Unassigned`,
    ]);

    const draft = state.items.get('a');
    const draft2 = state.items.get('b');
    const final = state.items.get('c');
    const unassigned = state.items.get('d');
    expect(draft?.parentGroupId).toBe(`${SWIMLANE_GROUP_PREFIX}Draft`);
    expect(draft2?.parentGroupId).toBe(`${SWIMLANE_GROUP_PREFIX}Draft`);
    expect(final?.parentGroupId).toBe(`${SWIMLANE_GROUP_PREFIX}Final`);
    expect(unassigned?.parentGroupId).toBe(`${SWIMLANE_GROUP_PREFIX}Unassigned`);
    // Same lane members flow left→right, lanes stack top→bottom.
    expect((draft2?.position.x ?? 0)).toBeGreaterThan(draft?.position.x ?? 0);
    expect(draft2?.position.y).toBe(draft?.position.y);
    expect((final?.position.y ?? 0)).toBeGreaterThan(draft?.position.y ?? 0);

    // Pure function: vertical orientation stacks members top→bottom and lanes left→right.
    const vertical = computeSwimlaneLayout(state.items, { orientation: 'vertical' });
    const laneIds = vertical.lanes.map((lane) => lane.id);
    expect(laneIds).toEqual([
      `${SWIMLANE_GROUP_PREFIX}Draft`,
      `${SWIMLANE_GROUP_PREFIX}Final`,
      `${SWIMLANE_GROUP_PREFIX}Unassigned`,
    ]);
    const draftLane = vertical.lanes[0];
    const finalLane = vertical.lanes[1];
    expect(draftLane && finalLane ? finalLane.position.x : 0).toBeGreaterThan(
      draftLane?.position.x ?? 0,
    );
    const vMembers = vertical.members.filter((item) => item.parentGroupId === `${SWIMLANE_GROUP_PREFIX}Draft`);
    expect(vMembers).toHaveLength(2);
    expect(vMembers[1] && vMembers[0] ? vMembers[1].position.y : 0).toBeGreaterThan(
      vMembers[0]?.position.y ?? 0,
    );

    // Switching to vertical via intent deletes nothing stale (same lane ids), and
    // removing all staged items prunes stale generated tracks.
    kernel.ctx.emit('intent:apply-swimlanes', { orientation: 'vertical' });
    kernel.state.commitGraph({
      patches: [
        { id: 'a', metadata: { ...kernel.state.getState().items.get('a')?.metadata, stage: null } },
        { id: 'b', metadata: { ...kernel.state.getState().items.get('b')?.metadata, stage: null } },
        { id: 'c', metadata: { ...kernel.state.getState().items.get('c')?.metadata, stage: null } },
        { id: 'd', metadata: { ...kernel.state.getState().items.get('d')?.metadata, stage: null } },
      ],
    });
    // Re-arranging after all items become Unassigned prunes the stale Draft/Final tracks.
    kernel.ctx.emit('intent:apply-swimlanes', { orientation: 'horizontal' });
    const after = kernel.state.getState();
    const remainingLanes = Array.from(after.items.values()).filter(
      (item) => item.kind === 'group' && item.metadata.swimlane === true,
    );
    expect(remainingLanes.map((lane) => lane.id)).toEqual([`${SWIMLANE_GROUP_PREFIX}Unassigned`]);

    kernel.dispose();
  });
});

describe('feature-file-relation-card', () => {
  afterEach(() => {
    cleanup();
  });

  it('validates field-level port compatibility between schema cards', () => {
    const source = makeItem('src', {
      kind: 'file',
      metadata: { layers: 'Background, Portrait', refs: 'moodboard.png', export: 'psd' },
    });
    const target = makeItem('dst', {
      kind: 'file',
      metadata: { tags: 'cover', layers: 'Base', refs: 'shared.psd', export: 'png' },
    });

    // default out -> default in is always compatible
    expect(validateFieldConnection(source, target, null, null)).toBe(true);
    // source ref-out (asset) -> target default in (asset) compatible
    expect(validateFieldConnection(source, target, 'ref-out', 'in')).toBe(true);
    // source layer-out (layer) -> target layer (layer) compatible
    expect(validateFieldConnection(source, target, 'layer-out', 'layer')).toBe(true);
    // source layer-out -> target tag (layer→meta) rejected
    const rejected = validateFieldConnection(source, target, 'layer-out', 'tag');
    expect(typeof rejected).toBe('string');
    expect(rejected).toContain('端口类型不兼容');
    // source export-out (output) -> target default in (asset) compatible
    expect(validateFieldConnection(source, target, 'export-out', 'in')).toBe(true);
    // unknown target port rejected
    expect(validateFieldConnection(source, target, 'ref-out', 'nope')).toContain('未知目标端口');
  });

  it('rejects incompatible field-level connections through the kernel intent while allowing generic links', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureFileRelationCardPlugin);
    await kernel.boot({ loadConfig: false });
    await kernel.enablePlugin(featureFileRelationCardPlugin.manifest.id);

    const rejections: string[] = [];
    kernel.ctx.on('canvas:connection-rejected', ({ reason }) => {
      rejections.push(reason);
    });

    kernel.state.commitGraph({
      upserts: [
        makeItem('a', { kind: 'file', metadata: { layers: 'L1', refs: 'x.png', export: 'png' } }),
        makeItem('b', { kind: 'file', metadata: { tags: 't1', layers: 'Base' } }),
      ],
    });

    // Incompatible field-level connection is rejected.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: 'a',
      targetId: 'b',
      kind: 'reference',
      sourceHandle: 'layer-out',
      targetHandle: 'tag',
    });
    expect(kernel.state.getState().relations.size).toBe(0);
    expect(rejections.length).toBe(1);

    // Generic connection (no handles) still allowed.
    kernel.ctx.emit('intent:connect-items', { sourceId: 'a', targetId: 'b', kind: 'reference' });
    expect(kernel.state.getState().relations.size).toBe(1);

    // Compatible field-level connection allowed and handles stored.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: 'a',
      targetId: 'b',
      kind: 'reference',
      sourceHandle: 'ref-out',
      targetHandle: 'in',
    });
    const relations = Array.from(kernel.state.getState().relations.values());
    expect(relations.length).toBe(2);
    expect(relations[1]?.sourceHandle).toBe('ref-out');
    expect(relations[1]?.targetHandle).toBe('in');

    // Sidebar panel renders schema card for selection with rows.
    kernel.state.setSelection(['a']);
    const panels = kernel.ui.getSnapshot().sidebarPanels;
    const panel = panels.find((p) => p.id === 'feature-file-relation-card-panel');
    expect(panel).toBeDefined();
    if (panel) {
      const PanelComponent = panel.component;
      render(createElement(PanelComponent, { ctx: kernel.ctx }));
      expect(screen.getByTestId('relation-card-panel')).toBeInTheDocument();
      expect(screen.getByText('图层')).toBeInTheDocument();
      expect(screen.getByText('引用')).toBeInTheDocument();
    }

    kernel.dispose();
    cleanup();
  });
});
