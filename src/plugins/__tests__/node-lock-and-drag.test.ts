import { FolderNode } from '@plugins/workspace-reactflow/components/nodes/FolderNode';
import { folderFocusPane } from '@plugins/feature-folder-focus';
import { markWorkingFile, readWorkingFiles } from '@plugins/feature-folder-focus/logic/workingFiles';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { LayerGizmoOverlay } from '@plugins/feature-layer-gizmo/components/LayerGizmoOverlay';
import {
  EMPTY_WORKSPACE_ACTIONS,
  WorkspaceActionsContext,
  toFlowNodes,
  type WorkspaceActions,
} from '@plugins/workspace-reactflow';
import {
  AudioPlayerCard,
  ColorSwatchCard,
  ImageNode,
  NoteNode,
} from '@plugins/workspace-reactflow/components/nodes';
import type { CanvasItem } from '@shared/domain';

function makeItem(id: string, overrides?: Partial<CanvasItem>): CanvasItem {
  return {
    id,
    kind: 'file',
    title: `${id}.wav`,
    sourcePath: `/projects/${id}.wav`,
    archiveSource: null,
    mimeType: 'audio/wav',
    position: { x: 100, y: 120 },
    size: { width: 260, height: 74 },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
    ...overrides,
  };
}

function renderWithProvider(node: ReturnType<typeof createElement>, actions?: Partial<WorkspaceActions>) {
  const merged: WorkspaceActions = { ...EMPTY_WORKSPACE_ACTIONS, folderPane: folderFocusPane, ...actions };
  return render(
    createElement(
      ReactFlowProvider,
      null,
      createElement(WorkspaceActionsContext.Provider, { value: merged }, node),
    ),
  );
}

afterEach(() => {
  cleanup();
});

describe('AudioPlayerCard and ColorSwatchCard dragging', () => {
  it('allows dragging on AudioPlayerCard body while keeping nodrag on the play button', () => {
    const item = makeItem('intro', {
      title: '入场音效.wav',
      metadata: { cardType: 'audio', durationSec: 28 },
    });
    const { container } = renderWithProvider(createElement(AudioPlayerCard, { item }));

    const body = container.querySelector('.fl-rf-audio-body');
    const playBtn = container.querySelector('.fl-rf-audio-play');
    expect(body).not.toBeNull();
    expect(playBtn).not.toBeNull();
    expect(body?.classList.contains('nodrag')).toBe(false);
    expect(body?.classList.contains('nopan')).toBe(false);
    expect(playBtn?.classList.contains('nodrag')).toBe(true);
    expect(playBtn?.classList.contains('nopan')).toBe(true);
  });

  it('allows dragging on ColorSwatchCard body without nodrag blocking the whole card', () => {
    const item = makeItem('palette', {
      title: '品牌色板.ase',
      mimeType: null,
      metadata: {
        cardType: 'swatch',
        swatches: JSON.stringify([
          { hex: '#004369', name: '深海蓝' },
          { hex: '#1B6E4B', name: '翠绿' },
        ]),
      },
    });
    const { container } = renderWithProvider(createElement(ColorSwatchCard, { item }));

    const body = container.querySelector('.fl-rf-swatch-body');
    const cell = container.querySelector('.fl-rf-swatch-cell');
    expect(body).not.toBeNull();
    expect(cell).not.toBeNull();
    expect(body?.classList.contains('nodrag')).toBe(false);
    expect(body?.classList.contains('nopan')).toBe(false);
    expect(cell?.classList.contains('nodrag')).toBe(false);
  });
});

describe('node lock badge, conversion, and state guards', () => {
  it('maps metadata.locked to React Flow draggable/deletable flags', () => {
    const locked = makeItem('locked-audio', { metadata: { locked: true, cardType: 'audio' } });
    const unlocked = makeItem('free-audio', { metadata: { cardType: 'audio' } });
    const items = new Map<string, CanvasItem>([
      [locked.id, locked],
      [unlocked.id, unlocked],
    ]);

    const nodes = toFlowNodes(items, new Set(), () => {});
    const lockedNode = nodes.find((n) => n.id === locked.id);
    const unlockedNode = nodes.find((n) => n.id === unlocked.id);

    expect(lockedNode?.draggable).toBe(false);
    expect(lockedNode?.deletable).toBe(false);
    expect(unlockedNode?.draggable).toBe(true);
    expect(unlockedNode?.deletable).toBe(true);
  });

  it('renders a clickable lock badge that triggers toggleLock on locked nodes', () => {
    const toggleLock = vi.fn();
    const lockedItem = makeItem('locked-audio', {
      title: '入场音效.wav',
      metadata: { cardType: 'audio', locked: true },
    });
    const { container, getByTestId } = renderWithProvider(
      createElement(AudioPlayerCard, { item: lockedItem }),
      { toggleLock },
    );

    const root = container.querySelector('.fl-rf-node');
    expect(root?.classList.contains('fl-rf-node--locked')).toBe(true);

    const badge = getByTestId('node-lock-badge');
    fireEvent.click(badge);
    expect(toggleLock).toHaveBeenCalledTimes(1);
    expect(toggleLock).toHaveBeenCalledWith(['locked-audio']);
  });

  it('blocks move, resize, and delete intents on locked items while allowing duplication as unlocked', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });
    try {
      const locked = makeItem('locked-node', {
        position: { x: 100, y: 100 },
        size: { width: 200, height: 100 },
        metadata: { locked: true },
      });
      const unlocked = makeItem('free-node', {
        position: { x: 400, y: 100 },
        size: { width: 200, height: 100 },
        metadata: {},
      });
      kernel.state.commitGraph({ upserts: [locked, unlocked] });

      kernel.ctx.emit('intent:move-items', {
        moves: [
          { id: locked.id, position: { x: 999, y: 999 } },
          { id: unlocked.id, position: { x: 500, y: 200 } },
        ],
      });
      expect(kernel.state.getState().items.get(locked.id)?.position).toEqual({ x: 100, y: 100 });
      expect(kernel.state.getState().items.get(unlocked.id)?.position).toEqual({ x: 500, y: 200 });

      kernel.ctx.emit('intent:resize-items', {
        resizes: [
          { id: locked.id, size: { width: 500, height: 500 } },
          { id: unlocked.id, size: { width: 320, height: 160 } },
        ],
      });
      expect(kernel.state.getState().items.get(locked.id)?.size).toEqual({ width: 200, height: 100 });
      expect(kernel.state.getState().items.get(unlocked.id)?.size).toEqual({ width: 320, height: 160 });

      kernel.ctx.emit('intent:duplicate-items', { ids: [locked.id] });
      const copy = Array.from(kernel.state.getState().items.values()).find((i) =>
        i.id.startsWith(`${locked.id}~copy-`),
      );
      expect(copy).toBeDefined();
      expect(copy?.metadata.locked).toBeUndefined();

      kernel.ctx.emit('intent:remove-items', { ids: [locked.id, unlocked.id] });
      expect(kernel.state.getState().items.has(locked.id)).toBe(true);
      expect(kernel.state.getState().items.has(unlocked.id)).toBe(false);
    } finally {
      kernel.dispose();
    }
  });

  it('hides resize handles on locked ImageNode and LayerGizmoOverlay and blocks NoteNode editing', async () => {
    const lockedImage = makeItem('locked-img', {
      kind: 'image',
      title: '锁定图.png',
      mimeType: 'image/png',
      displayUrl: 'blob:http://localhost/locked',
      metadata: { locked: true },
    });
    const imageRender = renderWithProvider(
      createElement(ImageNode, { item: lockedImage, selected: true }),
    );
    expect(imageRender.container.querySelectorAll('.fl-rf-folder-resizer-handle').length).toBe(0);
    cleanup();

    const lockedNote = makeItem('locked-note', {
      kind: 'note',
      title: '锁定笔记.md',
      mimeType: 'text/markdown',
      metadata: { locked: true, content: '只读内容' },
    });
    const noteRender = renderWithProvider(createElement(NoteNode, { item: lockedNote }));
    const editBtn = noteRender.container.querySelector('.fl-rf-note-toggle') as HTMLButtonElement;
    expect(editBtn.disabled).toBe(true);
    fireEvent.doubleClick(noteRender.container.querySelector('.fl-rf-note-body')!);
    expect(noteRender.container.querySelector('textarea')).toBeNull();
    cleanup();

    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });
    try {
      kernel.state.commitGraph({ upserts: [lockedImage] });
      act(() => {
        kernel.state.setSelection([lockedImage.id], false);
      });
      const gizmo = render(createElement(LayerGizmoOverlay, { ctx: kernel.ctx }));
      expect(gizmo.container.querySelectorAll('button[aria-label^="调整大小"]').length).toBe(0);
    } finally {
      kernel.dispose();
    }
  });
});

it('renders focus files above an integrated horizontal divider, mirroring folder viewMode and interactions', () => {
  const folder = makeItem('folder', {
    kind: 'folder',
    size: { width: 340, height: 280 },
    metadata: { viewMode: 'list' },
  });
  const a = makeItem('a');
  const b = makeItem('b');
  expect(markWorkingFile(folder, folder)).toBeNull();
  for (const child of [a, b, a]) {
    Object.assign(folder.metadata, markWorkingFile(folder, child));
  }
  expect(readWorkingFiles(folder.metadata.workingFiles).map((e) => e.id)).toEqual(['a', 'b']);

  const updateItemMetadata = vi.fn();
  const openLightbox = vi.fn();
  const inspectFileInLineage = vi.fn();
  const startChildDrag = vi.fn();
  const resizeItem = vi.fn();
  const view = renderWithProvider(
    createElement(FolderNode, { item: folder, childPreviews: [a, b] }),
    { updateItemMetadata, openLightbox, inspectFileInLineage, startChildDrag, resizeItem },
  );

  // Integrated inside the host .fl-rf-node card instead of floating outside
  const hostNode = view.container.querySelector('.fl-rf-node');
  const workingPane = view.container.querySelector('.fl-working[data-working-folder="folder"]');
  expect(hostNode).not.toBeNull();
  expect(workingPane).not.toBeNull();
  expect(hostNode!.contains(workingPane)).toBe(true);

  // Mirrors folder viewMode ('list') inside the working pane
  const workingRows = workingPane!.querySelectorAll('.fl-rf-folder-list-row');
  expect(workingRows.length).toBe(2);
  expect(hostNode!.querySelectorAll('.fl-rf-folder-list-row')).toHaveLength(2);
  expect(hostNode!.querySelector('.fl-rf-folder-more-btn')).toBeNull();

  // Matches folder item interactions: click inspects lineage, doubleClick opens lightbox, pointerDown drags
  fireEvent.pointerDown(workingRows[0]!);
  expect(startChildDrag).toHaveBeenCalledWith('folder', a, expect.anything());
  fireEvent.click(workingRows[0]!);
  expect(inspectFileInLineage).toHaveBeenCalledWith('/projects/a.wav', false);
  fireEvent.doubleClick(workingRows[0]!);
  expect(openLightbox).toHaveBeenCalledWith(a);

  // Remove button only removes the targeted working mark
  fireEvent.click(view.getByLabelText('移出焦点区 a.wav'));
  expect(updateItemMetadata.mock.calls[0][0]).toBe(folder.id);
  expect(readWorkingFiles(updateItemMetadata.mock.calls[0][1].workingFiles).map((e) => e.id)).toEqual(['b']);

  // Collapsing changes presentation only, without shrinking the host card.
  expect(view.getByRole('separator').getAttribute('aria-orientation')).toBe('horizontal');
  fireEvent.click(view.getByLabelText('收起焦点区'));
  expect(resizeItem).not.toHaveBeenCalled();
  expect(updateItemMetadata).toHaveBeenLastCalledWith('folder', { workingOpen: false });
  cleanup();

  // Collapsed state shows integrated top rail inside .fl-rf-node
  const collapsedFolder = makeItem('folder-collapsed', {
    kind: 'folder',
    size: { width: 340, height: 280 },
    metadata: { viewMode: 'list', workingOpen: false, workingFiles: updateItemMetadata.mock.calls[0][1].workingFiles },
  });
  const collapsedView = renderWithProvider(
    createElement(FolderNode, { item: collapsedFolder, childPreviews: [a, b] }),
    { updateItemMetadata, resizeItem },
  );
  const rail = collapsedView.container.querySelector('.fl-working-rail[data-working-folder="folder-collapsed"]');
  const mainRows = collapsedView.container.querySelectorAll('.fl-rf-folder-list-row');
  expect(mainRows).toHaveLength(1);
  expect(mainRows[0]!.textContent).toContain(a.title);
  expect(rail).not.toBeNull();
  expect(collapsedView.container.querySelector('.fl-rf-node')!.contains(rail)).toBe(true);
  fireEvent.click(rail!);
  expect(resizeItem).not.toHaveBeenCalled();
  expect(updateItemMetadata).toHaveBeenLastCalledWith('folder-collapsed', { workingOpen: true });
});

it('renders grid and stack view modes identically in the upper focus zone', () => {
  const a = makeItem('a');
  const b = makeItem('b');
  const workingFiles = JSON.stringify([
    { id: 'a', path: a.sourcePath!, name: a.title, kind: 'file', size: 0, mtimeMs: 0, mimeType: a.mimeType },
    { id: 'b', path: b.sourcePath!, name: b.title, kind: 'file', size: 0, mtimeMs: 0, mimeType: b.mimeType },
  ]);

  const gridFolder = makeItem('folder-grid', {
    kind: 'folder',
    size: { width: 560, height: 280 },
    metadata: { viewMode: 'grid', workingOpen: true, workingFiles },
  });
  const gridView = renderWithProvider(
    createElement(FolderNode, { item: gridFolder, childPreviews: [a, b] }),
  );
  expect(gridView.container.querySelectorAll('.fl-rf-folder-tile')).toHaveLength(2);
  expect(gridView.container.querySelectorAll('.fl-working .fl-rf-folder-grid--virtual .fl-rf-folder-tile').length).toBe(2);
  cleanup();

  const stackFolder = makeItem('folder-stack', {
    kind: 'folder',
    size: { width: 560, height: 280 },
    metadata: { viewMode: 'stack', workingOpen: true, workingFiles },
  });
  const stackView = renderWithProvider(
    createElement(FolderNode, { item: stackFolder, childPreviews: [a, b] }),
  );
  expect(stackView.container.querySelectorAll('.fl-rf-folder-stack-card')).toHaveLength(2);
  expect(stackView.container.querySelectorAll('.fl-working .fl-rf-folder-stack-card').length).toBe(2);
});
