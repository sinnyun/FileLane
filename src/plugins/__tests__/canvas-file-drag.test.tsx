import {ObjectLinks} from '../feature-lineage-tracker/components/ObjectLinks';
import {syncDisk} from '@core/file-tools/sync';
import { QuickPeekPopover } from '../workspace-reactflow/components/QuickPeekPopover';
import { SideExpandFrame } from '../workspace-reactflow/components/SideExpandFrame';
import { fireEvent, render, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { useWorkspaceActions } from '../workspace-reactflow/components/useWorkspaceActions';
import { createLazyThumbStore } from '../workspace-reactflow/components/workspaceHelpers';
import { indexedEntryToPreviewItem } from '../workspace-reactflow/components/nodes/helpers';
import { resolveFileSource } from '../workspace-reactflow/logic/fileReference';

const child = indexedEntryToPreviewItem(
  {
    id: 'lazy',
    name: 'logo.png',
    path: 'C:/Root/art/logo.png',
    kind: 'image',
    size: 5,
    mtimeMs: 1,
    mimeType: 'image/png',
  },
  null,
);

it('prefers the explicit panel, then the nearest visible ancestor with a matching path boundary', () => {
  const folder = { ...child, id: 'root', sourcePath: 'c:\\root', kind: 'folder' as const };
  const art = { ...folder, id: 'art', sourcePath: 'C:/Root/art/' };
  const items = new Map([
    [art.id, art],
    [folder.id, folder],
  ]);
  expect(resolveFileSource(items, folder.id, child)).toBe(folder);
  expect(resolveFileSource(items, '', child)).toBe(art);
  expect(resolveFileSource(items, '', { ...child, sourcePath: 'C:/Root/artist/a' })).toBe(folder);
  expect(resolveFileSource(items, 'removed', child)).toBeUndefined();
});

it('creates a connected file on drop and undoes the entire placement together', async () => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  const container = document.createElement('div');
  container.getBoundingClientRect = () => new DOMRect(0, 0, 900, 600);
  const hook = renderHook(() =>
    useWorkspaceActions({
      ctx: kernel.ctx,
      containerRef: { current: container },
      childDragCleanupRef: { current: null },
      lazyThumbStore: createLazyThumbStore(),
      dropTargetFolderId: null,
      focusedContainerId: null,
      handleExpandArchive: vi.fn(),
      fitView: vi.fn(),
      screenToFlowPosition: ({ x, y }) => ({ x: x / 2, y: y / 2 }),
      setSelectedEdgeId: vi.fn(),
      setQuickPeek: vi.fn(),
      setSideExpandFolderId: vi.fn(),
      setLightboxItem: vi.fn(),
      setFocusedContainerId: vi.fn(),
      setChildDragGhost: vi.fn(),
    }),
  );
  const placed = vi.fn();
  let grid: import('../workspace-reactflow/logic/folderGrid').GridDragBatch | undefined;
  const view = render(
    <div data-canvas-drag-source="">
      <button
        onPointerDown={(e) => hook.result.current.actions.startChildDrag('', child, e, placed, grid)}
      >
        drag
      </button>
    </div>,
  );
  const button = view.getByText('drag');
  button.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  const down = () =>
    fireEvent.pointerDown(button, { pointerId: 1, button: 0, clientX: 10, clientY: 10 });
  const point = { pointerId: 1, clientX: 600, clientY: 400 };
  try {
    const panel = document.createElement('div');
    panel.dataset.dropArchive = '';
    const original = document.elementFromPoint;
    const collect = vi.fn();
    const off = kernel.ctx.on('archive:collect', collect);
    try {
      document.elementFromPoint = () => panel;
      down();
      fireEvent.pointerMove(window, point);
      fireEvent.pointerUp(window, point);
      expect(collect).toHaveBeenCalledWith({ paths: [child.sourcePath] });
      expect(kernel.state.getState().items.size).toBe(0);
      expect(placed).not.toHaveBeenCalled();
    } finally {
      off();
      document.elementFromPoint = original;
    }
    down();
    fireEvent.pointerUp(window, point);
    down();
    fireEvent.pointerMove(window, point);
    fireEvent.pointerUp(window, { ...point, clientX: 50, clientY: 50 });
    down();
    fireEvent.pointerMove(window, point);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(window, point);
    expect(kernel.state.getState().items.size).toBe(0);
    down();
    fireEvent.pointerMove(window, point);
    fireEvent.pointerUp(window, { ...point, pointerId: 2 });
    expect(placed).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, point);
    expect(placed).toHaveBeenCalledTimes(1);
    const state = kernel.state.getState();
    expect(state.items.size).toBe(2);
    const [edge] = [...state.relations.values()];
    expect(edge?.kind).toBe('reference');
    expect(state.items.get(edge!.sourceId)?.sourcePath).toBe('C:/Root/art');
    expect(state.items.get(edge!.targetId)).toMatchObject({
      sourcePath: child.sourcePath,
      position: { x: 212, y: 138 },
      parentGroupId: null,
      metadata: { refOf: child.id, refSourceFolder: edge!.sourceId },
    });
    expect(kernel.state.undo()).toBe(true);
    expect(kernel.state.getState().items.size).toBe(0);
    expect(kernel.state.getState().relations.size).toBe(0);
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const desktop = vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
    const native = vi.fn().mockResolvedValue(false);
    kernel.bridge.setMockHandler('fs:drag', native);
    try {
      const batch = {
        items: [child, { ...child, id: 'b', sourcePath: 'C:/Root/art/图.txt' }],
        isCurrent: vi.fn(() => true), reorder: vi.fn(),
      };
      grid = batch;
      for (const current of [false, true]) {
        batch.isCurrent.mockReturnValue(current);
        down();
        fireEvent.pointerMove(window, { ...point, buttons: 1, altKey: true });
        fireEvent.pointerUp(window, point);
      }
      expect(native).toHaveBeenCalledExactlyOnceWith({ paths: [child.sourcePath, 'C:/Root/art/图.txt'] });
      expect(batch.reorder).not.toHaveBeenCalled();
      expect(kernel.state.getState().items.size).toBe(0);
      expect(placed).toHaveBeenCalledTimes(1);
    } finally {
      grid = undefined;
      desktop.mockRestore();
      platform.mockRestore();
    }
    const secondDrop = { ...point, clientX: 860, clientY: 260 };
    down();
    fireEvent.pointerMove(window, secondDrop);
    fireEvent.pointerUp(window, secondDrop);
    const placedRef = [...kernel.state.getState().items.values()].find((item) => item.metadata.isRef);
    expect(placedRef).toBeDefined();
    expect(placedRef?.metadata.stage).toBeUndefined();
  } finally {
    view.unmount();
    hook.unmount();
    kernel.dispose();
  }
});

it.each(['quick', 'side'])('%s panel routes file presses but leaves pin buttons alone', (mode) => {
  const folder = {
    ...child,
    kind: 'folder' as const,
    id: 'parent',
    title: 'art',
    sourcePath: 'C:/Root/art',
  };
  const props = {
    childrenItems: [child],
    onClose: vi.fn(),
    onPinRef: vi.fn(),
    onOpenLightbox: vi.fn(),
    onDragFile: vi.fn(),
  };
  const view = render(
    mode === 'side' ? (
      <SideExpandFrame {...props} folder={folder} />
    ) : (
      <QuickPeekPopover
        {...props}
        item={folder}
        mode="folder"
        anchorX={0}
        anchorY={0}
        onModeChange={vi.fn()}
        onSelectVersion={vi.fn()}
      />
    ),
  );
  try {
    const card = view.container.querySelector(
      '.fl-rf-side-expand-card, .fl-rf-quickpeek-img-card',
    )!;
    fireEvent.pointerDown(card, { button: 0 });
    expect(props.onDragFile).toHaveBeenCalledWith(folder.id, child, expect.anything());
    const pin = card.querySelector('button')!;
    fireEvent.pointerDown(pin, { button: 0 });
    fireEvent.click(pin);
    expect(props.onDragFile).toHaveBeenCalledTimes(1);
    expect(props.onPinRef).toHaveBeenCalledWith(folder.id, child);
  } finally {
    view.unmount();
  }
});

it('edits a reverse reference, survives a folder rename and isolates the next project', async()=>{
  const kernel=new FrontendKernel();
  await kernel.boot({loadConfig:false});
  const art={...child,id:'art',sourcePath:'C:/Root/kit/art.ai'};
  const draft={...child,id:'draft',sourcePath:'C:/Root/box.psd'};
  const items=new Map([[art.id,art],[draft.id,draft]]);
  const view=render(<ObjectLinks ctx={kernel.ctx} path={art.sourcePath} items={items}/>);
  try{
    fireEvent.change(view.getByLabelText('文件关系'),{target:{value:'-uses'}});
    fireEvent.change(view.getByLabelText('关联文件'),{target:{value:'c:/root/box.psd'}});
    fireEvent.click(view.getByText('添加关联'));
    const before=kernel.state.toWorkspaceDocument();
    const link=before.objectGraph!.links[0]!;
    expect(before.objectGraph!.paths[link.from]).toBe(draft.sourcePath);
    expect(before.objectGraph!.paths[link.to]).toBe(art.sourcePath);
    syncDisk(kernel.state,[{from:'C:/Root/kit',to:'C:/Root/new'}]);
    expect(kernel.state.getState().objectGraph!.paths[link.to]).toBe('C:/Root/new/art.ai');
    view.rerender(<ObjectLinks ctx={kernel.ctx} path={draft.sourcePath} items={items}/>);
    fireEvent.click(view.getByText('解除'));
    expect(kernel.state.getState().objectGraph!.links).toHaveLength(0);
    kernel.state.clearWorkspace();
    expect(kernel.state.getState().objectGraph).toBeUndefined();
  } finally {view.unmount();kernel.dispose();}
});
