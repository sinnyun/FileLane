import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import {
  CONNECTION_REJECTION_REASONS,
  DEFAULT_CLIPBOARD_OFFSET,
  RELATION_PORT_TYPES,
  copySelection,
  featureFlowAssistPlugin,
  getClipboard,
  getPortDescriptor,
  pasteClipboard,
  validateConnectionCandidate,
} from '@plugins/feature-flow-assist';

interface RejectionRecord {
  sourceId: string;
  targetId: string;
  reason: string;
}

function makeItem(
  id: string,
  overrides: Partial<CanvasItem> & { kind: CanvasItem['kind'] },
): CanvasItem {
  return {
    id,
    title: `${id}.bin`,
    sourcePath: `/library/${id}`,
    archiveSource: null,
    mimeType: null,
    position: { x: 0, y: 0 },
    size: { width: 160, height: 120 },
    rotation: 0,
    zIndex: 0,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: { size: 1024 },
    ...overrides,
  };
}

async function bootWithPlugin(): Promise<FrontendKernel> {
  const kernel = new FrontendKernel();
  kernel.registerPlugin(featureFlowAssistPlugin);
  await kernel.boot({ loadConfig: false });
  return kernel;
}

describe('feature-flow-assist', () => {
  let activeKernel: FrontendKernel | null = null;

  afterEach(() => {
    activeKernel?.dispose();
    activeKernel = null;
  });

  it('copies two connected items and pastes a fresh batch as one undoable step', async () => {
    const kernel = await bootWithPlugin();
    activeKernel = kernel;

    const folder = makeItem('folder-1', {
      kind: 'folder',
      title: 'Albums',
      position: { x: 10, y: 20 },
      size: { width: 200, height: 120 },
      metadata: { size: 0, manual: true },
    });
    const image = makeItem('image-1', {
      kind: 'image',
      title: 'photo.png',
      sourcePath: '/photos/photo.png',
      mimeType: 'image/png',
      position: { x: 260, y: 80 },
      size: { width: 160, height: 140 },
      zIndex: 2,
      metadata: { size: 4096, mtimeMs: 1700000000000 },
    });
    const relation: CanvasRelation = {
      id: 'rel-folder-image',
      sourceId: folder.id,
      targetId: image.id,
      kind: 'contains',
      label: 'album contents',
    };

    kernel.state.commitGraph({
      upserts: [folder, image],
      relations: new Map([[relation.id, relation]]),
    });
    kernel.state.setSelection([folder.id, image.id], false);

    // Copy: RealFlow captures both nodes and the internal relation.
    const payload = copySelection(kernel.ctx);
    expect(payload).not.toBeNull();
    expect(payload?.nodes.map((n) => n.id).sort()).toEqual(['folder-1', 'image-1']);
    expect(payload?.edges).toHaveLength(1);
    expect(payload?.edges[0]?.source).toBe('folder-1');
    expect(payload?.edges[0]?.target).toBe('image-1');
    expect(getClipboard(kernel.ctx)).toBe(payload);

    // Paste: fresh ids, offset positions, preserved topology + metadata.
    const pasted = pasteClipboard(kernel.ctx);
    expect(pasted).not.toBeNull();
    if (!pasted) {
      return;
    }
    expect(pasted.items).toHaveLength(2);
    expect(pasted.relations).toHaveLength(1);

    const newIds = pasted.items.map((item) => item.id);
    for (const id of newIds) {
      expect(id).not.toBe(folder.id);
      expect(id).not.toBe(image.id);
      // RealFlow uid() ids look like n_<base36>.
      expect(id.startsWith('n_')).toBe(true);
    }

    const pastedFolder = pasted.items.find((item) => item.metadata.pastedFrom === folder.id);
    const pastedImage = pasted.items.find((item) => item.metadata.pastedFrom === image.id);
    expect(pastedFolder).toBeDefined();
    expect(pastedImage).toBeDefined();
    if (!pastedFolder || !pastedImage) {
      return;
    }

    // Positions offset by default {x: 32, y: 32}.
    expect(pastedFolder.position).toEqual({ x: 10 + 32, y: 20 + 32 });
    expect(pastedImage.position).toEqual({ x: 260 + 32, y: 80 + 32 });
    expect(DEFAULT_CLIPBOARD_OFFSET).toEqual({ x: 32, y: 32 });

    // Domain fields preserved.
    expect(pastedFolder.kind).toBe('folder');
    expect(pastedFolder.title).toBe('Albums');
    expect(pastedFolder.size).toEqual({ width: 200, height: 120 });
    expect(pastedImage.kind).toBe('image');
    expect(pastedImage.title).toBe('photo.png');
    expect(pastedImage.sourcePath).toBe('/photos/photo.png');
    expect(pastedImage.mimeType).toBe('image/png');
    expect(pastedImage.size).toEqual({ width: 160, height: 140 });
    expect(pastedImage.zIndex).toBe(2);
    expect(pastedImage.loadedLod).toBe('lod0');
    expect(pastedImage.metadata.size).toBe(4096);
    expect(pastedImage.metadata.mtimeMs).toBe(1700000000000);

    // Internal relation remapped to the pasted endpoints.
    const pastedRelation = pasted.relations[0];
    expect(pastedRelation).toBeDefined();
    if (!pastedRelation) {
      return;
    }
    expect(pastedRelation.id).not.toBe(relation.id);
    expect(pastedRelation.kind).toBe('contains');
    expect(pastedRelation.sourceId).toBe(pastedFolder.id);
    expect(pastedRelation.targetId).toBe(pastedImage.id);
    expect(pastedRelation.label).toBe('album contents');

    // Applied to state and selected.
    const afterPaste = kernel.state.getState();
    expect(afterPaste.items.size).toBe(4);
    expect(afterPaste.relations.size).toBe(2);
    expect(afterPaste.relations.get(pastedRelation.id)).toEqual(pastedRelation);
    expect(Array.from(afterPaste.selection).sort()).toEqual([...newIds].sort());

    // One undo removes the whole pasted batch (items + relation).
    expect(kernel.state.undo()).toBe(true);
    const afterUndo = kernel.state.getState();
    expect(afterUndo.items.size).toBe(2);
    expect(afterUndo.items.has(folder.id)).toBe(true);
    expect(afterUndo.items.has(image.id)).toBe(true);
    expect(afterUndo.relations.size).toBe(1);
    expect(afterUndo.relations.has(pastedRelation.id)).toBe(false);
    for (const id of newIds) {
      expect(afterUndo.items.has(id)).toBe(false);
    }

    // Redo restores the pasted batch in one step.
    expect(kernel.state.redo()).toBe(true);
    const afterRedo = kernel.state.getState();
    expect(afterRedo.items.size).toBe(4);
    expect(afterRedo.relations.size).toBe(2);
    expect(afterRedo.items.has(pastedFolder.id)).toBe(true);
    expect(afterRedo.items.has(pastedImage.id)).toBe(true);
    expect(afterRedo.relations.get(pastedRelation.id)).toEqual(pastedRelation);
  });

  it('supports custom paste offsets and repeated pastes with unique ids', async () => {
    const kernel = await bootWithPlugin();
    activeKernel = kernel;

    const a = makeItem('a', { kind: 'note', position: { x: 0, y: 0 } });
    const b = makeItem('b', { kind: 'file', position: { x: 200, y: 0 } });
    kernel.state.commitGraph({
      upserts: [a, b],
      relations: new Map([
        [
          'rel-a-b',
          { id: 'rel-a-b', sourceId: 'a', targetId: 'b', kind: 'reference', label: null },
        ],
      ]),
    });
    kernel.state.setSelection(['a', 'b'], false);
    copySelection(kernel.ctx);

    const first = pasteClipboard(kernel.ctx, { x: 10, y: 5 });
    const second = pasteClipboard(kernel.ctx);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    if (!first || !second) {
      return;
    }

    expect(first.items[0]?.position.x).toBe(10);
    expect(second.items[0]?.position.x).toBe(32);

    const allIds = new Set([...first.items, ...second.items].map((item) => item.id));
    expect(allIds.size).toBe(4);
    expect(kernel.state.getState().relations.size).toBe(3);
  });

  it('validates typed port connections via intent:connect-items', async () => {
    const kernel = await bootWithPlugin();
    activeKernel = kernel;

    const note = makeItem('note-1', { kind: 'note' });
    const folder = makeItem('folder-1', { kind: 'folder' });
    const image = makeItem('image-1', { kind: 'image' });
    const file = makeItem('file-1', { kind: 'file' });
    const otherImage = makeItem('image-2', { kind: 'image' });

    kernel.state.commitGraph({ upserts: [note, folder, image, file, otherImage] });

    const rejections: RejectionRecord[] = [];
    const offRejected = kernel.ctx.on('canvas:connection-rejected', (payload) => {
      rejections.push(payload);
    });

    // note --contains--> folder : rejected by kind rule.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: note.id,
      targetId: folder.id,
      kind: 'contains',
    });
    expect(kernel.state.getState().relations.size).toBe(0);
    expect(rejections).toHaveLength(1);
    expect(rejections[0]).toEqual({
      sourceId: note.id,
      targetId: folder.id,
      reason: CONNECTION_REJECTION_REASONS.containsSource,
    });
    expect(rejections[0]?.reason).toBe('only folders, groups or archives can contain items');

    // folder --contains--> image : succeeds.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: folder.id,
      targetId: image.id,
      kind: 'contains',
    });
    let relations = Array.from(kernel.state.getState().relations.values());
    expect(relations).toHaveLength(1);
    expect(relations[0]).toMatchObject({
      sourceId: folder.id,
      targetId: image.id,
      kind: 'contains',
    });
    expect(rejections).toHaveLength(1);

    // Duplicate same-kind relation : rejected.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: folder.id,
      targetId: image.id,
      kind: 'contains',
    });
    expect(kernel.state.getState().relations.size).toBe(1);
    expect(rejections).toHaveLength(2);
    expect(rejections[1]?.reason).toBe('duplicate relation');

    // Same pair with a different kind is allowed (no duplicate).
    kernel.ctx.emit('intent:connect-items', {
      sourceId: folder.id,
      targetId: image.id,
      kind: 'link',
    });
    expect(kernel.state.getState().relations.size).toBe(2);
    expect(rejections).toHaveLength(2);

    // derived: image-1 --> file-1 succeeds. Note as an endpoint is rejected.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: note.id,
      targetId: image.id,
      kind: 'derived',
    });
    expect(kernel.state.getState().relations.size).toBe(2);
    expect(rejections[2]?.reason).toBe('derived links connect image or file items');

    kernel.ctx.emit('intent:connect-items', {
      sourceId: image.id,
      targetId: file.id,
      kind: 'derived',
    });
    expect(kernel.state.getState().relations.size).toBe(3);

    // derived cycle: file-1 --> image-1 would close image-1 -> file-1 -> image-1.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: file.id,
      targetId: image.id,
      kind: 'derived',
    });
    expect(kernel.state.getState().relations.size).toBe(3);
    expect(rejections[3]?.reason).toBe('would create a cycle');

    // A non-cyclic derived chain extension still works: file-1 --> image-2.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: file.id,
      targetId: otherImage.id,
      kind: 'derived',
    });
    expect(kernel.state.getState().relations.size).toBe(4);

    // reference must start from note or file.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: image.id,
      targetId: note.id,
      kind: 'reference',
    });
    expect(kernel.state.getState().relations.size).toBe(4);
    expect(rejections[4]?.reason).toBe('reference links must start from a note or file');

    kernel.ctx.emit('intent:connect-items', {
      sourceId: note.id,
      targetId: image.id,
      kind: 'reference',
    });
    expect(kernel.state.getState().relations.size).toBe(5);

    // link is allowed between any two different items, and rejects self loops.
    kernel.ctx.emit('intent:connect-items', {
      sourceId: note.id,
      targetId: note.id,
      kind: 'link',
    });
    expect(kernel.state.getState().relations.size).toBe(5);
    expect(rejections[5]?.reason).toBe('self loop');

    // Pure validator: contains cycle across folders is rejected as well.
    const folderB = makeItem('folder-2', { kind: 'folder' });
    kernel.state.commitGraph({ upserts: [folderB] });
    relations = Array.from(kernel.state.getState().relations.values());
    expect(
      validateConnectionCandidate(
        { sourceId: folderB.id, targetId: folder.id, kind: 'contains' },
        { items: kernel.state.getState().items, relations: kernel.state.getState().relations },
      ),
    ).toBe(true);
    kernel.ctx.emit('intent:connect-items', {
      sourceId: folderB.id,
      targetId: folder.id,
      kind: 'contains',
    });
    kernel.ctx.emit('intent:connect-items', {
      sourceId: folder.id,
      targetId: folderB.id,
      kind: 'contains',
    });
    const lastRejection = rejections[rejections.length - 1];
    expect(lastRejection?.reason).toBe('would create a cycle');
    expect(relations.length).toBe(5);

    offRejected();
  });

  it('exposes port metadata and typed validation helpers', () => {
    expect(RELATION_PORT_TYPES).toEqual({
      link: 'any',
      reference: 'reference',
      contains: 'container',
      derived: 'derivative',
    });

    const descriptor = getPortDescriptor(makeItem('n', { kind: 'note' }));
    expect(descriptor.kind).toBe('note');
    expect(descriptor.sourceRelationKinds).toContain('reference');
    expect(descriptor.sourceRelationKinds).toContain('link');
    expect(descriptor.sourceRelationKinds).not.toContain('contains');
    expect(descriptor.sourceRelationKinds).not.toContain('derived');
    expect(descriptor.targetRelationKinds).toContain('contains');

    const container = getPortDescriptor(makeItem('f', { kind: 'folder' }));
    expect(container.sourceRelationKinds).toContain('contains');
    expect(container.label).toBe('Folder');

    const items = new Map<string, CanvasItem>([
      ['i1', makeItem('i1', { kind: 'image' })],
      ['i2', makeItem('i2', { kind: 'image' })],
      ['n1', makeItem('n1', { kind: 'note' })],
    ]);
    const relations = new Map<string, CanvasRelation>([
      ['r1', { id: 'r1', sourceId: 'i1', targetId: 'i2', kind: 'derived', label: null }],
    ]);
    const snapshot = { items, relations };

    expect(
      validateConnectionCandidate({ sourceId: 'i2', targetId: 'i1', kind: 'derived' }, snapshot),
    ).toBe('would create a cycle');
    expect(
      validateConnectionCandidate({ sourceId: 'i1', targetId: 'n1', kind: 'derived' }, snapshot),
    ).toBe('derived links connect image or file items');
    expect(
      validateConnectionCandidate({ sourceId: 'n1', targetId: 'i1', kind: 'link' }, snapshot),
    ).toBe(true);
    // Note -> image 'contains' is invalid; folder -> note is not in this snapshot.
    expect(
      validateConnectionCandidate({ sourceId: 'n1', targetId: 'i1', kind: 'contains' }, snapshot),
    ).toBe('only folders, groups or archives can contain items');
  });

  it('registers the RealFlow alignment guide computer on kernel.assist', async () => {
    const kernel = await bootWithPlugin();
    activeKernel = kernel;

    expect(kernel.assist.hasGuideComputer()).toBe(true);

    const moving = { x: 104, y: 200, width: 100, height: 80 };
    const others = [
      { x: 100, y: 50, width: 100, height: 60 },
      { x: 400, y: 197, width: 60, height: 50 },
    ];
    const snap = kernel.assist.computeGuides(moving, others, 6);

    expect(snap.dx).not.toBe(0);
    expect(snap.dy).not.toBe(0);
    expect(snap.dx).toBe(-4);
    expect(snap.dy).toBe(-3);
    expect(snap.guides.length).toBeGreaterThan(0);
    expect(snap.guides.some((g) => g.axis === 'x' && g.value === 100)).toBe(true);
    expect(snap.guides.some((g) => g.axis === 'y' && g.value === 197)).toBe(true);

    // No nearby rect -> no correction and no guides.
    const far = kernel.assist.computeGuides(
      moving,
      [{ x: 5000, y: 5000, width: 10, height: 10 }],
      6,
    );
    expect(far).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it('registers context menu items for duplicate and delete', async () => {
    const kernel = await bootWithPlugin();
    activeKernel = kernel;

    const menu = kernel.ui.getSnapshot().contextMenuItems;
    const duplicate = menu.find((item) => item.id === 'flow-assist-duplicate');
    const remove = menu.find((item) => item.id === 'flow-assist-delete');
    expect(duplicate).toBeDefined();
    expect(duplicate?.label).toBe('Duplicate');
    expect(duplicate?.hint).toBe('Ctrl+D');
    expect(duplicate?.order).toBe(10);
    expect(remove).toBeDefined();
    expect(remove?.label).toBe('Delete');
    expect(remove?.hint).toBe('Del');
    expect(remove?.order).toBe(90);
    expect(remove?.danger).toBe(true);

    const item = makeItem('item-1', { kind: 'note', position: { x: 0, y: 0 } });
    kernel.state.commitGraph({ upserts: [item] });
    kernel.state.setSelection([item.id], false);

    kernel.ui.openContextMenu({ x: 10, y: 20, targetIds: [item.id] });
    expect(kernel.ui.getSnapshot().contextMenu).not.toBeNull();
    duplicate?.onSelect([item.id]);
    expect(kernel.ui.getSnapshot().contextMenu).toBeNull();
    expect(kernel.state.getState().items.size).toBe(2);

    const copied = Array.from(kernel.state.getState().items.keys()).find((id) => id !== item.id);
    expect(copied).toBeDefined();
    if (copied) {
      remove?.onSelect([copied]);
      kernel.state.flush();
      expect(kernel.state.getState().items.has(copied)).toBe(false);
    }
  });

  it('handles keyboard shortcuts for copy, paste, undo/redo, duplicate and select-all', async () => {
    const kernel = await bootWithPlugin();
    activeKernel = kernel;

    const a = makeItem('a', { kind: 'note', position: { x: 0, y: 0 } });
    const b = makeItem('b', { kind: 'note', position: { x: 100, y: 0 } });
    kernel.state.commitGraph({ upserts: [a, b] });
    kernel.state.setSelection(['a'], false);

    const dispatch = (init: KeyboardEventInit): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      window.dispatchEvent(event);
      return event;
    };

    // Ctrl+C copies the selection.
    const copyEvent = dispatch({ key: 'c', ctrlKey: true });
    expect(copyEvent.defaultPrevented).toBe(true);
    expect(getClipboard(kernel.ctx)?.nodes).toHaveLength(1);

    // Ctrl+V pastes it.
    const pasteEvent = dispatch({ key: 'v', ctrlKey: true });
    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(kernel.state.getState().items.size).toBe(3);

    // Ctrl+Z undoes the paste.
    const undoEvent = dispatch({ key: 'z', ctrlKey: true });
    expect(undoEvent.defaultPrevented).toBe(true);
    expect(kernel.state.getState().items.size).toBe(2);

    // Ctrl+Shift+Z redoes it.
    const redoEvent = dispatch({ key: 'Z', ctrlKey: true, shiftKey: true });
    expect(redoEvent.defaultPrevented).toBe(true);
    expect(kernel.state.getState().items.size).toBe(3);

    // Ctrl+Y redoes as well (undo first).
    dispatch({ key: 'z', ctrlKey: true });
    expect(kernel.state.getState().items.size).toBe(2);
    const redoYEvent = dispatch({ key: 'y', ctrlKey: true });
    expect(redoYEvent.defaultPrevented).toBe(true);
    expect(kernel.state.getState().items.size).toBe(3);

    // Ctrl+D duplicates current selection.
    kernel.state.setSelection(['a'], false);
    const dupEvent = dispatch({ key: 'd', ctrlKey: true });
    expect(dupEvent.defaultPrevented).toBe(true);
    expect(kernel.state.getState().items.size).toBe(4);

    // Ctrl+A selects all items.
    const selectAllEvent = dispatch({ key: 'a', ctrlKey: true });
    expect(selectAllEvent.defaultPrevented).toBe(true);
    expect(kernel.state.getState().selection.size).toBe(4);

    // Meta+C also works (macOS Cmd).
    kernel.state.setSelection(['b'], false);
    const metaCopy = dispatch({ key: 'c', metaKey: true });
    expect(metaCopy.defaultPrevented).toBe(true);
    expect(getClipboard(kernel.ctx)?.nodes.map((n) => n.id)).toEqual(['b']);
  });

  it('ignores keyboard shortcuts when the target is editable', async () => {
    const kernel = await bootWithPlugin();
    activeKernel = kernel;

    const item = makeItem('item-1', { kind: 'note' });
    kernel.state.commitGraph({ upserts: [item] });
    kernel.state.setSelection([item.id], false);

    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      const event = new KeyboardEvent('keydown', {
        key: 'd',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(kernel.state.getState().items.size).toBe(1);

      const textarea = document.createElement('textarea');
      document.body.appendChild(textarea);
      textarea.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      textarea.remove();
    } finally {
      input.remove();
    }
  });

  it('cleans up guide computer, validator, shortcuts and menu items on disable', async () => {
    const kernel = await bootWithPlugin();
    activeKernel = kernel;

    const note = makeItem('note-1', { kind: 'note' });
    const folder = makeItem('folder-1', { kind: 'folder' });
    kernel.state.commitGraph({ upserts: [note, folder] });

    // Before disable: validator active, guide computer registered, menu present.
    expect(kernel.assist.hasGuideComputer()).toBe(true);
    expect(
      kernel.state.validateConnection({
        sourceId: note.id,
        targetId: folder.id,
        kind: 'contains',
      }),
    ).toBe('only folders, groups or archives can contain items');
    expect(kernel.ui.getSnapshot().contextMenuItems.length).toBeGreaterThanOrEqual(2);
    kernel.state.setSelection([note.id, folder.id], false);
    expect(copySelection(kernel.ctx)).not.toBeNull();
    expect(getClipboard(kernel.ctx)).not.toBeNull();

    const disabled = await kernel.disablePlugin('feature-flow-assist');
    expect(disabled).toBe(true);

    // Guide computer unregistered.
    expect(kernel.assist.hasGuideComputer()).toBe(false);
    expect(kernel.assist.computeGuides({ x: 0, y: 0, width: 10, height: 10 }, [])).toEqual({
      dx: 0,
      dy: 0,
      guides: [],
    });

    // Connection validator cleared -> note --contains--> folder is now accepted.
    expect(
      kernel.state.validateConnection({
        sourceId: note.id,
        targetId: folder.id,
        kind: 'contains',
      }),
    ).toBe(true);
    const rejections: string[] = [];
    kernel.ctx.on('canvas:connection-rejected', ({ reason }) => {
      rejections.push(reason);
    });
    kernel.ctx.emit('intent:connect-items', {
      sourceId: note.id,
      targetId: folder.id,
      kind: 'contains',
    });
    expect(rejections).toEqual([]);
    expect(kernel.state.getState().relations.size).toBe(1);

    // Context menu items removed.
    expect(kernel.ui.getSnapshot().contextMenuItems).toEqual([]);

    // Keyboard listener removed: Ctrl+A no longer selects items through the plugin.
    kernel.state.setSelection([], false);
    const event = new KeyboardEvent('keydown', {
      key: 'a',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    expect(kernel.state.getState().selection.size).toBe(0);

    // Clipboard state cleared for this kernel.
    expect(getClipboard(kernel.ctx)).toBeNull();
  });
});
