import { createElement } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { LayerGizmoOverlay } from '@plugins/feature-layer-gizmo/components/LayerGizmoOverlay';
import {
  computeResizedItems,
  resizeBoundsFromHandle,
} from '@plugins/feature-layer-gizmo/logic/geometry';
import {
  EMPTY_WORKSPACE_ACTIONS,
  WorkspaceActionsContext,
  type WorkspaceActions,
} from '@plugins/workspace-reactflow';
import { ImageNode } from '@plugins/workspace-reactflow/components/nodes/ImageNode';
import { computeAspectFitSize } from '@plugins/workspace-reactflow/components/nodes/helpers';
import type { CanvasItem } from '@shared/domain';

function makeImageItem(id: string, overrides?: Partial<CanvasItem>): CanvasItem {
  return {
    id,
    kind: 'image',
    title: `${id}.png`,
    sourcePath: `/photos/${id}.png`,
    archiveSource: null,
    mimeType: 'image/png',
    position: { x: 0, y: 0 },
    size: { width: 180, height: 140 },
    rotation: 0,
    zIndex: 0,
    parentGroupId: null,
    displayUrl: 'blob:http://localhost/sample',
    loadedLod: 'lod1',
    metadata: {},
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('ImageNode proportional aspect-ratio display & resizing', () => {
  it('computes balanced aspect-fit sizes for landscape, portrait, and square thumbnails', () => {
    expect(computeAspectFitSize({ width: 180, height: 140 }, 1600, 900)).toEqual({
      width: 180,
      height: 101,
    });
    expect(computeAspectFitSize({ width: 180, height: 140 }, 800, 1200)).toEqual({
      width: 120,
      height: 180,
    });
    expect(computeAspectFitSize({ width: 180, height: 140 }, 1000, 1000)).toEqual({
      width: 180,
      height: 180,
    });
  });

  it('auto-fits node size on image load and shows proportional NodeResizer handles when selected', () => {
    const fitItemSize = vi.fn();
    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      fitItemSize,
    };

    const item = makeImageItem('portrait', { size: { width: 180, height: 140 } });
    const { container } = render(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          WorkspaceActionsContext.Provider,
          { value: actions },
          createElement(ImageNode, { item, selected: true }),
        ),
      ),
    );

    const img = container.querySelector('img.fl-rf-image-thumb')!;
    expect(img).not.toBeNull();
    Object.defineProperty(img, 'naturalWidth', { value: 600, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 900, configurable: true });
    fireEvent.load(img);

    expect(fitItemSize).toHaveBeenCalledTimes(1);
    expect(fitItemSize).toHaveBeenCalledWith('portrait', { width: 120, height: 180 });
    expect(container.querySelectorAll('.fl-rf-folder-resizer-handle').length).toBeGreaterThan(0);
  });

  it('skips redundant fitItemSize calls when current node box already matches thumbnail ratio', () => {
    const fitItemSize = vi.fn();
    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      fitItemSize,
    };

    const item = makeImageItem('matched', { size: { width: 320, height: 180 } });
    const { container } = render(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          WorkspaceActionsContext.Provider,
          { value: actions },
          createElement(ImageNode, { item, selected: false }),
        ),
      ),
    );

    const img = container.querySelector('img.fl-rf-image-thumb')!;
    Object.defineProperty(img, 'naturalWidth', { value: 1600, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 900, configurable: true });
    fireEvent.load(img);

    expect(fitItemSize).not.toHaveBeenCalled();
  });

  it('falls back to lazyThumbStore by sourcePath when item.displayUrl is null after reload', () => {
    let cachedUrl: string | undefined;
    const listeners = new Set<() => void>();
    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      getLazyThumbUrl: (_id, sourcePath) =>
        sourcePath === '/photos/ref.png' ? cachedUrl : undefined,
      subscribeLazyThumbs: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const item = makeImageItem('ref-1', {
      sourcePath: '/photos/ref.png',
      displayUrl: null,
      loadedLod: 'lod0',
    });
    const { container } = render(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          WorkspaceActionsContext.Provider,
          { value: actions },
          createElement(ImageNode, { item, selected: false }),
        ),
      ),
    );

    expect(container.querySelector('.fl-rf-image-placeholder')).not.toBeNull();

    act(() => {
      cachedUrl = 'asset://fallback-lod1.png';
      for (const listener of listeners) listener();
    });

    const img = container.querySelector('img.fl-rf-image-thumb') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('asset://fallback-lod1.png');
  });

  it('locks LayerGizmoOverlay corner resize strictly to aspect ratio for image nodes', () => {
    const start = { x: 100, y: 100, width: 160, height: 90 };

    // Dragging SE horizontally only must grow height proportionally to keep 16:9.
    const se = resizeBoundsFromHandle(start, 'se', 160, 0, 24, true);
    expect(se).toEqual({ x: 100, y: 100, width: 320, height: 180 });

    // Dragging NW anchors bottom-right (260, 190) and keeps 16:9.
    const nw = resizeBoundsFromHandle(start, 'nw', -80, -10, 24, true);
    expect(nw.width).toBeCloseTo(240);
    expect(nw.height).toBeCloseTo(135);
    expect(nw.x + nw.width).toBeCloseTo(260);
    expect(nw.y + nw.height).toBeCloseTo(190);

    // Shrinking past minSize clamps uniformly without distorting ratio.
    const minClamped = resizeBoundsFromHandle(start, 'se', -500, -500, 36, true);
    expect(minClamped.width).toBeCloseTo(64);
    expect(minClamped.height).toBeCloseTo(36);

    const item = makeImageItem('img-1', {
      position: { x: 100, y: 100 },
      size: { width: 160, height: 90 },
    });
    const resized = computeResizedItems([item], start, se, 'se', 24, true);
    expect(resized).toEqual([{ id: 'img-1', size: { width: 320, height: 180 } }]);
  });

  it('dispatches proportional intent:resize-items from LayerGizmoOverlay when dragging an image handle', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const img = makeImageItem('hero', {
      position: { x: 100, y: 100 },
      size: { width: 160, height: 90 },
    });
    kernel.state.commitGraph({ upserts: [img] });
    kernel.state.setSelection(['hero'], false);

    const { container, getByLabelText } = render(
      createElement(LayerGizmoOverlay, { ctx: kernel.ctx }),
    );
    expect(container.querySelector('[data-testid="layer-gizmo-hud"]')?.textContent).toContain('等比');

    const seHandle = getByLabelText('调整大小 SE');
    fireEvent.pointerDown(seHandle, { clientX: 260, clientY: 190 });
    // Drag right by +160px with zero Y movement -> height MUST still double to 180px!
    fireEvent.pointerMove(window, { clientX: 420, clientY: 190 });
    fireEvent.pointerUp(window);

    expect(kernel.state.getState().items.get('hero')?.size).toEqual({
      width: 320,
      height: 180,
    });

    kernel.dispose();
  });

  it('follows live canvas:drag-positions updates in LayerGizmoOverlay while dragging a selected node', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const img = makeImageItem('dragged', {
      position: { x: 100, y: 120 },
      size: { width: 160, height: 90 },
    });
    kernel.state.commitGraph({ upserts: [img] });
    kernel.state.setSelection(['dragged'], false);

    const { container } = render(createElement(LayerGizmoOverlay, { ctx: kernel.ctx }));
    const frame = container.querySelector('[data-testid="layer-gizmo-frame"]') as HTMLElement;
    expect(frame.style.left).toBe('100px');
    expect(frame.style.top).toBe('120px');

    act(() => {
      kernel.ctx.emit('canvas:drag-positions', {
        positions: [{ id: 'dragged', position: { x: 260, y: 185 } }],
      });
    });
    expect(frame.style.left).toBe('260px');
    expect(frame.style.top).toBe('185px');

    // Clearing transient drag positions falls back to committed CanvasState position.
    act(() => {
      kernel.ctx.emit('canvas:drag-positions', { positions: [] });
    });
    expect(frame.style.left).toBe('100px');
    expect(frame.style.top).toBe('120px');

    kernel.dispose();
  });

  it('skips duplicate world-space frame for single native-resizable nodes and uses world coords for multi-select', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const img = makeImageItem('single-img', {
      position: { x: 100, y: 120 },
      size: { width: 160, height: 90 },
    });
    const note: CanvasItem = {
      ...img,
      id: 'note-1',
      kind: 'note',
      title: 'note.md',
      position: { x: 300, y: 120 },
      size: { width: 140, height: 100 },
      metadata: {},
    };
    const stubCanvas = {
      bounds: () => null,
      toWorld: (p: { x: number; y: number }) => p,
    };

    kernel.state.commitGraph({ upserts: [img, note] });
    kernel.state.setViewport({
      x: 500,
      y: 300,
      zoom: 2,
      width: 1200,
      height: 800,
      bounds: { minX: -250, minY: -150, maxX: 350, maxY: 250 },
    });
    kernel.state.setSelection(['single-img'], false);

    const single = render(
      createElement(LayerGizmoOverlay, { ctx: kernel.ctx, canvas: stubCanvas }),
    );
    expect(single.container.querySelector('[data-testid="layer-gizmo-frame"]')).toBeNull();
    single.unmount();

    act(() => {
      kernel.state.setSelection(['single-img', 'note-1'], false);
    });
    const multi = render(
      createElement(LayerGizmoOverlay, { ctx: kernel.ctx, canvas: stubCanvas }),
    );
    const frame = multi.container.querySelector('[data-testid="layer-gizmo-frame"]') as HTMLElement;
    expect(frame).not.toBeNull();
    expect(frame.style.left).toBe('100px');
    expect(frame.style.top).toBe('120px');
    expect(frame.style.width).toBe('340px');
    expect(frame.style.height).toBe('100px');

    act(() => {
      kernel.ctx.emit('canvas:drag-positions', {
        positions: [
          { id: img.id, position: { x: -20, y: 70 } },
          { id: note.id, position: { x: 180, y: 70 } },
        ],
      });
    });
    expect(frame.style.left).toBe('0px');
    expect(frame.style.top).toBe('0px');
    expect(frame.style.transform).toBe('translate3d(-20px, 70px, 0px)');
    expect(frame.style.width).toBe('340px');
    act(() => { kernel.ctx.emit('canvas:drag-positions', { positions: [] }); });
    expect(frame.style.transform).toBe('');
    expect(frame.style.left).toBe('100px');

    kernel.dispose();
  });
});
