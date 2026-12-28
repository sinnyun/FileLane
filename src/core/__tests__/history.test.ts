import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem, CanvasRelation } from '@shared/domain';

function makeItem(id: string, x = 0, y = 0): CanvasItem {
  return {
    id,
    kind: 'image',
    title: `${id}.png`,
    sourcePath: `/photos/${id}.png`,
    archiveSource: null,
    mimeType: 'image/png',
    position: { x, y },
    size: { width: 160, height: 120 },
    rotation: 0,
    zIndex: 0,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
  };
}

function makeRel(id: string, sourceId: string, targetId: string): CanvasRelation {
  return { id, sourceId, targetId, kind: 'link', label: null };
}

describe('StateService history (zundo) and transactions', () => {
  let activeKernel: FrontendKernel | null = null;

  afterEach(() => {
    activeKernel?.dispose();
    activeKernel = null;
  });

  it('persists v2 bindings through undo, redo and project changes without downgrading', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });
    const original = kernel.state.toWorkspaceDocument();
    const graph = {paths:{a:'a.psd',b:'b.pdf'},links:[{from:'a',to:'b',type:'spec'}]};
    kernel.state.setObjectGraph(graph);
    const copy = kernel.state.toWorkspaceDocument();
    expect(copy.version).toBe(2);
    expect(kernel.state.undo()).toBe(true);
    expect(kernel.state.toWorkspaceDocument().objectGraph).toBeUndefined();
    expect(kernel.state.toWorkspaceDocument().version).toBe(2);
    expect(kernel.state.redo()).toBe(true);
    expect(kernel.state.getState().objectGraph).toEqual(graph);
    kernel.state.loadWorkspaceDocument(original);
    expect(kernel.state.toWorkspaceDocument().version).toBe(1);
    expect(kernel.state.getState().objectGraph).toBeUndefined();
    kernel.state.loadWorkspaceDocument(copy);
    expect(kernel.state.getState().objectGraph).toEqual(graph);
    expect(()=>kernel.state.loadWorkspaceDocument({...copy,version:99})).toThrow();
    expect(()=>kernel.state.loadWorkspaceDocument({...copy,objectGraph:{paths:{},links:graph.links}})).toThrow();
    expect(kernel.state.getState().objectGraph).toEqual(graph);
  });

  it('commitGraph applies item + relation changes as one undoable step and emits events', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    const events: string[] = [];
    const historyEvents: Array<{ canUndo: boolean; canRedo: boolean }> = [];
    kernel.ctx.on('canvas:items-added', () => events.push('added'));
    kernel.ctx.on('canvas:relations-changed', () => events.push('relations'));
    kernel.ctx.on('canvas:history-changed', (payload) => {
      historyEvents.push({ canUndo: payload.canUndo, canRedo: payload.canRedo });
    });

    expect(kernel.state.getHistoryState()).toEqual({
      canUndo: false,
      canRedo: false,
      pastCount: 0,
      futureCount: 0,
    });

    kernel.state.commitGraph({
      upserts: [makeItem('a'), makeItem('b')],
      relations: new Map([['r1', makeRel('r1', 'a', 'b')]]),
    });
    expect(events).toContain('added');
    expect(events).toContain('relations');
    expect(kernel.state.getState().items.size).toBe(2);
    expect(kernel.state.getState().relations.size).toBe(1);
    expect(kernel.state.getHistoryState().pastCount).toBe(1);
    expect(historyEvents[historyEvents.length - 1]?.canUndo).toBe(true);

    // Second commit moves both items.
    kernel.state.commitGraph({
      patches: [
        { id: 'a', position: { x: 100, y: 0 } },
        { id: 'b', position: { x: 300, y: 0 } },
      ],
    });
    expect(kernel.state.getState().items.get('a')?.position.x).toBe(100);

    // Undo restores both positions in one step.
    expect(kernel.state.undo()).toBe(true);
    expect(kernel.state.getState().items.get('a')?.position.x).toBe(0);
    expect(kernel.state.getState().items.get('b')?.position.x).toBe(0);
    expect(kernel.state.getHistoryState().canRedo).toBe(true);

    // Undo again removes items + relations committed together.
    expect(kernel.state.undo()).toBe(true);
    expect(kernel.state.getState().items.size).toBe(0);
    expect(kernel.state.getState().relations.size).toBe(0);
    expect(kernel.state.undo()).toBe(false);

    // Redo brings them back.
    expect(kernel.state.redo()).toBe(true);
    expect(kernel.state.getState().items.size).toBe(2);
    expect(kernel.state.getState().relations.size).toBe(1);
  });

  it('loadWorkspaceDocument and clearWorkspace reset history; selection is pruned on undo', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({ upserts: [makeItem('a'), makeItem('b')] });
    kernel.state.setSelection(['a', 'b']);
    kernel.state.commitGraph({ deletes: ['a'] });
    expect(kernel.state.getState().selection.has('a')).toBe(false);

    kernel.state.undo();
    // 'a' is back in items; selection remains valid subset of current items.
    expect(kernel.state.getState().items.has('a')).toBe(true);
    for (const id of kernel.state.getState().selection) {
      expect(kernel.state.getState().items.has(id)).toBe(true);
    }

    kernel.state.clearWorkspace();
    expect(kernel.state.getHistoryState()).toEqual({
      canUndo: false,
      canRedo: false,
      pastCount: 0,
      futureCount: 0,
    });
  });

  it('duplicate-items clones items and internal relations with fresh ids in one undo step', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({
      upserts: [makeItem('a'), makeItem('b')],
      relations: new Map([['r1', makeRel('r1', 'a', 'b')]]),
    });
    kernel.ctx.emit('intent:duplicate-items', { ids: ['a', 'b'], offset: { x: 50, y: 60 } });

    const state = kernel.state.getState();
    expect(state.items.size).toBe(4);
    expect(state.relations.size).toBe(2);
    const copies = Array.from(state.items.values()).filter((item) => item.id.includes('~copy-'));
    expect(copies).toHaveLength(2);
    for (const copy of copies) {
      expect(copy.position.x).toBeGreaterThanOrEqual(50);
    }
    const copiedRel = Array.from(state.relations.values()).find((rel) => rel.id.includes('rel-copy-'));
    expect(copiedRel).toBeDefined();
    expect(copiedRel?.sourceId).toContain('~copy-');
    expect(copiedRel?.targetId).toContain('~copy-');
    expect(state.selection.size).toBe(2);

    kernel.state.undo();
    expect(kernel.state.getState().items.size).toBe(2);
    expect(kernel.state.getState().relations.size).toBe(1);
  });

  it('insert-on-relation replaces A→B with A→N→B in a single undoable commit', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({
      upserts: [makeItem('a'), makeItem('b')],
      relations: new Map([['r1', makeRel('r1', 'a', 'b')]]),
    });
    kernel.ctx.emit('intent:insert-on-relation', {
      relationId: 'r1',
      item: makeItem('n', 200, 50),
    });

    const state = kernel.state.getState();
    expect(state.items.has('n')).toBe(true);
    expect(state.relations.has('r1')).toBe(false);
    const rels = Array.from(state.relations.values());
    expect(rels).toHaveLength(2);
    expect(rels.some((rel) => rel.sourceId === 'a' && rel.targetId === 'n')).toBe(true);
    expect(rels.some((rel) => rel.sourceId === 'n' && rel.targetId === 'b')).toBe(true);

    kernel.state.undo();
    const restored = kernel.state.getState();
    expect(restored.items.has('n')).toBe(false);
    expect(restored.relations.has('r1')).toBe(true);
    expect(restored.relations.size).toBe(1);
  });

  it('reparent-items updates parentGroupId and position and emits items-updated', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    const group = makeItem('g');
    group.kind = 'group';
    kernel.state.commitGraph({ upserts: [group, makeItem('child')] });

    const updated: string[] = [];
    kernel.ctx.on('canvas:items-updated', ({ items }) => {
      updated.push(...items.map((item) => item.id));
    });
    kernel.ctx.emit('intent:reparent-items', {
      reparents: [{ id: 'child', parentGroupId: 'g', position: { x: 20, y: 20 } }],
    });
    expect(kernel.state.getState().items.get('child')?.parentGroupId).toBe('g');
    expect(kernel.state.getState().items.get('child')?.position).toEqual({ x: 20, y: 20 });
    expect(updated).toEqual(['child']);
  });

  it('rejects invalid connections via the connection-rejected event', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({ upserts: [makeItem('a'), makeItem('b')] });
    const rejected: string[] = [];
    kernel.ctx.on('canvas:connection-rejected', ({ reason }) => rejected.push(reason));

    // Self loop rejected.
    kernel.ctx.emit('intent:connect-items', { sourceId: 'a', targetId: 'a' });
    expect(rejected).toEqual(['不能连接到自身']);
    expect(kernel.state.getState().relations.size).toBe(0);

    // Multiple validators are evaluated in order; first rejection wins.
    const rejectAll = (): string => 'blocked by policy';
    const dispose = kernel.state.registerConnectionValidator(rejectAll);
    kernel.ctx.emit('intent:connect-items', { sourceId: 'a', targetId: 'b' });
    expect(rejected[rejected.length - 1]).toBe('blocked by policy');
    expect(kernel.state.getState().relations.size).toBe(0);

    dispose();
    kernel.ctx.emit('intent:connect-items', { sourceId: 'a', targetId: 'b' });
    expect(kernel.state.getState().relations.size).toBe(1);
  });
});
