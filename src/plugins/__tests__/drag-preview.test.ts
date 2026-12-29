import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { NodeChangeset } from '@xyflow/react';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem } from '@shared/domain';
import {
  useCanvasDragSync,
  type DragSnapCache,
} from '../workspace-reactflow/components/useCanvasDragSync';
import { toFlowNodes } from '../workspace-reactflow/logic/converters';
import {
  createDragPreview,
  mapNodeClass,
  settleIncidentPreview,
} from '../workspace-reactflow/components/dragPreview';
import type { CanvasFlowNode } from '../workspace-reactflow/types';

describe('single-card drag preview', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  function fixture() {
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    const root = document.createElement('div');
    const card = document.createElement('div');
    card.className = 'react-flow__node';
    card.dataset.id = 'a';
    card.style.willChange = 'opacity';
    const toolbar = document.createElement('div');
    toolbar.className = 'react-flow__node-toolbar';
    toolbar.dataset.id = 'a';
    const map = document.createElement('div');
    map.className = mapNodeClass({ id: 'a' });
    root.append(card, toolbar, map);
    document.body.append(root);
    const node = { id: 'a', position: { x: -10, y: 20 } } as CanvasFlowNode;
    return { root, card, toolbar, map, node };
  }

  it('translates the card and map in world coordinates and toolbar in screen coordinates', () => {
    const { root, card, toolbar, map, node } = fixture();
    const preview = createDragPreview(root, node, 0.5)!;
    expect(card.style.willChange).toBe('translate');
    expect(preview.move({ x: 10, y: 12 }, 0.5)).toBe(true);
    expect(card.style.translate).toBe('20px -8px');
    expect(map.style.translate).toBe('20px -8px');
    expect(toolbar.style.translate).toBe('10px -4px');
    expect(preview.position).toEqual({ x: 10, y: 12 });
    expect(node.position).toEqual({ x: -10, y: 20 });
    preview.clear();
    expect(card.style.translate).toBe('');
    expect(card.style.willChange).toBe('opacity');
    expect(toolbar.style.translate).toBe('');
    expect(map.style.translate).toBe('');
  });

  it('batches repeated pointer moves but retains the latest snapped position on drop', () => {
    const { root, card, node } = fixture();
    const frames = new Map<number, FrameRequestCallback>();
    let counter = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.set(++counter, cb);
      return counter;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const preview = createDragPreview(root, node, 1)!;
    preview.move({ x: 0, y: 21 }, 1);
    preview.move({ x: 20, y: 22 }, 1);
    preview.move({ x: 50, y: 52 }, 1);
    expect(frames.size).toBe(1);
    expect(card.style.translate).toBe('10px 1px');
    expect(preview.position).toEqual({ x: 50, y: 52 });
    const [id, paint] = [...frames][0]!;
    frames.delete(id);
    paint(16);
    expect(card.style.translate).toBe('60px 32px');
    preview.move({ x: 88, y: 83 }, 1);
    expect(preview.position).toEqual({ x: 88, y: 83 });
    preview.clear();
    expect(frames.size).toBe(0);
    expect(card.style.translate).toBe('');
  });

  it('refuses changes after zoom or removal and does not take over an existing translation', () => {
    const { root, card, node } = fixture();
    const preview = createDragPreview(root, node, 1)!;
    expect(preview.move({ x: 1, y: 1 }, 0.8)).toBe(false);
    card.remove();
    expect(preview.move({ x: 1, y: 1 }, 1)).toBe(false);
    preview.clear();
    root.append(card);
    card.style.translate = '1px 2px';
    expect(createDragPreview(root, node, 1)).toBeNull();
  });

  it('does not overwrite an independently translated replacement toolbar', () => {
    const { root, card, toolbar, node } = fixture();
    const preview = createDragPreview(root, node, 1)!;
    expect(preview.move({ x: 10, y: 30 }, 1)).toBe(true);
    const replacement = toolbar.cloneNode() as HTMLDivElement;
    replacement.style.translate = '5px 6px';
    toolbar.replaceWith(replacement);
    expect(preview.move({ x: 40, y: 60 }, 1)).toBe(false);
    preview.clear();
    expect(replacement.style.translate).toBe('5px 6px');
    expect(card.style.translate).toBe('');
  });

  it('settles the exact latest preview position immediately for a newly incident relation', () => {
    const { root, card, node } = fixture();
    const ref = { current: createDragPreview(root, node, 1) };
    expect(ref.current!.move({ x: 400, y: 500 }, 1)).toBe(true);
    expect(settleIncidentPreview(ref, new Map())).toBeNull();
    expect(ref.current).not.toBeNull();
    expect(
      settleIncidentPreview(
        ref,
        new Map([
          [
            'edge',
            {
              id: 'edge',
              sourceId: node.id,
              targetId: 'other',
              kind: 'link',
              label: null,
            },
          ],
        ]),
      ),
    ).toEqual({ id: node.id, position: { x: 400, y: 500 } });
    expect(ref.current).toBeNull();
    expect(card.style.translate).toBe('');
  });
});

describe('canvas drag preview session', () => {
  async function fixture(kind: CanvasItem['kind'] = 'note') {
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });
    const note: CanvasItem = {
      id: 'note',
      kind,
      title: 'a',
      position: { x: 40, y: 80 },
      size: { width: 200, height: 120 },
      parentGroupId: null,
      sourcePath: kind === 'image' ? 'D:/素材/a.png' : null,
      mimeType: null,
      archiveSource: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: {},
      rotation: 0,
      zIndex: 1,
    };
    const other: CanvasItem = { ...note, id: 'other', title: 'b', position: { x: 1500, y: 1500 } };
    kernel.state.commitGraph({ upserts: [note, other] });
    const nodesRef = {
      current: toFlowNodes(kernel.state.getState().items, new Set(['note']), () => {}),
    };
    const activeDragIdsRef = { current: new Set<string>() };
    const dragSnapCacheRef = { current: null as DragSnapCache | null };
    const root = document.createElement('div');
    const card = document.createElement('div');
    card.className = 'react-flow__node';
    card.dataset.id = note.id;
    root.append(card);
    document.body.append(root);
    const hook = renderHook(() =>
      useCanvasDragSync({
        ctx: kernel.ctx,
        containerRef: { current: root },
        getZoom: () => 1,
        nodesRef,
        activeDragIdsRef,
        dragSnapCacheRef,
        commitNodes: (nodes) => {
          nodesRef.current = nodes;
        },
        setGuides: vi.fn(),
        setSelectedEdgeId: vi.fn(),
        setDropTargetFolderId: vi.fn(),
      }),
    );
    const node = nodesRef.current.find((candidate) => candidate.id === note.id)!;
    const otherNode = nodesRef.current.find((candidate) => candidate.id === other.id)!;
    const raw = { x: 400, y: 500 };
    const emittedSizes: number[] = [];
    const off = kernel.ctx.on('canvas:drag-positions', ({ positions }) => {
      emittedSizes.push(positions.length);
    });
    const changes = (position: { x: number; y: number }, dragging: boolean) =>
      new NodeChangeset<CanvasFlowNode>([{ type: 'position', id: note.id, position, dragging }]);
    const move = (position = raw, dragging = true) =>
      hook.result.current.handleNodesChange(changes(position, dragging));
    const start = () =>
      hook.result.current.handleNodeDragStart(new MouseEvent('mousedown'), node, [node]);
    const stop = () =>
      hook.result.current.handleNodeDragStop(new MouseEvent('mouseup'), node, [node]);
    let mounted = true;
    const unmount = () => {
      if (mounted) {
        hook.unmount();
        mounted = false;
      }
    };
    const dispose = () => {
      unmount();
      off();
      kernel.dispose();
      root.remove();
      vi.unstubAllGlobals();
    };
    return {
      kernel,
      note,
      node,
      raw,
      card,
      nodesRef,
      activeDragIdsRef,
      emittedSizes,
      start,
      move,
      stop,
      unmount,
      hook,
      otherNode,
      dispose,
    };
  }

  it('hands a real file to Windows without committing the final node position', async () => {
    const f = await fixture('image');
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    vi.spyOn(f.kernel.bridge, 'isTauri').mockReturnValue(true);
    const drag = vi.fn().mockResolvedValue(false);
    f.kernel.bridge.setMockHandler('fs:drag', drag);
    try {
      act(() => {
        f.start();
        f.move();
        const edge = new MouseEvent('mousemove', { buttons: 1, clientX: -5, clientY: 200 });
        f.hook.result.current.handleNodeDrag(edge, f.node, [f.node]);
        f.hook.result.current.handleNodeDrag(edge, f.node, [f.node]);
        f.move(f.raw, false);
        f.stop();
      });
      expect(drag).toHaveBeenCalledExactlyOnceWith({ paths: ['D:/素材/a.png'] });
      expect(f.card.style.translate).toBe('');
      expect(f.kernel.state.getState().items.get('note')?.position).toEqual(f.note.position);
      expect(f.activeDragIdsRef.current.size).toBe(0);
      expect(f.emittedSizes.at(-1)).toBe(0);
    } finally {
      platform.mockRestore();
      f.dispose();
    }
  });

  it('keeps core unchanged during preview and discards the trailing raw echo and stop after Escape', async () => {
    const f = await fixture();
    try {
      act(() => {
        f.start();
        expect(f.emittedSizes).toEqual([1]);
        f.move();
      });
      expect(f.card.style.translate).toBe('360px 420px');
      expect(f.kernel.state.getState().items.get('note')?.position).toEqual(f.note.position);
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        f.move(f.raw, false);
        f.stop();
      });
      expect(f.card.style.translate).toBe('');
      expect(f.activeDragIdsRef.current.size).toBe(0);
      expect(f.emittedSizes.at(-1)).toBe(0);
      expect(f.nodesRef.current.find((candidate) => candidate.id === f.note.id)?.position).toEqual(
        f.note.position,
      );
      expect(f.kernel.state.getState().items.get('note')?.position).toEqual(f.note.position);
      // A following normal drag must still work and commit just once.
      act(() => {
        f.start();
        f.move();
        f.move(f.raw, false);
        f.stop();
      });
      expect(f.kernel.state.getState().items.get('note')?.position).toEqual(f.raw);
      expect(f.kernel.state.undo()).toBe(true);
      expect(f.kernel.state.getState().items.get('note')?.position).toEqual(f.note.position);
    } finally {
      f.dispose();
    }
  });

  it('switches back to controlled position updates if a relation is added mid-drag', async () => {
    const f = await fixture();
    try {
      act(() => {
        f.start();
        f.move();
      });
      expect(f.card.style.translate).not.toBe('');
      act(() => {
        f.kernel.state.commitGraph({
          relations: new Map([
            [
              'edge',
              {
                id: 'edge',
                sourceId: 'note',
                targetId: 'other',
                kind: 'link',
                label: null,
              },
            ],
          ]),
        });
        f.move({ x: 450, y: 530 });
      });
      expect(f.card.style.translate).toBe('');
      expect(f.nodesRef.current.find((candidate) => candidate.id === f.note.id)?.position).toEqual({
        x: 450,
        y: 530,
      });
      act(() => {
        f.move({ x: 450, y: 530 }, false);
        f.stop();
      });
      expect(f.kernel.state.getState().items.get('note')?.position).toEqual({ x: 450, y: 530 });
      expect(f.kernel.state.getState().relations.size).toBe(1);
    } finally {
      f.dispose();
    }
  });

  it('restores the committed position and releases the save guard at a project-root switch', async () => {
    const f = await fixture();
    try {
      act(() => {
        f.start();
        f.move();
        f.kernel.state.setWorkspaceMeta('other workspace', 'C:/different');
      });
      expect(f.card.style.translate).toBe('');
      expect(f.emittedSizes.at(-1)).toBe(0);
      act(() => {
        f.move(f.raw, false);
        f.stop();
      });
      expect(f.kernel.state.getState().items.get(f.note.id)?.position).toEqual(f.note.position);
    } finally {
      f.dispose();
    }
  });

  it('rolls back a native stop echo without its matching callback and releases the guard', async () => {
    const f = await fixture();
    try {
      await act(async () => {
        f.start();
        f.move();
        f.move(f.raw, false);
        await Promise.resolve();
      });
      expect(f.card.style.translate).toBe('');
      expect(f.emittedSizes.at(-1)).toBe(0);
      expect(f.nodesRef.current.find((candidate) => candidate.id === f.note.id)?.position).toEqual(
        f.note.position,
      );
      expect(f.kernel.state.getState().items.get(f.note.id)?.position).toEqual(f.note.position);
    } finally {
      f.dispose();
    }
  });

  it('releases the save guard when leaving a workspace mid-drag', async () => {
    const f = await fixture();
    try {
      act(() => {
        f.start();
        f.move();
      });
      expect(f.emittedSizes.at(-1)).toBe(1);
      f.unmount();
      expect(f.emittedSizes.at(-1)).toBe(0);
      expect(f.card.style.translate).toBe('');
      expect(f.kernel.state.getState().items.get(f.note.id)?.position).toEqual(f.note.position);
    } finally {
      f.dispose();
    }
  });

  it('keeps a folder/container on the controlled path even when persisted direct relations are absent', async () => {
    const f = await fixture('folder');
    try {
      act(() => {
        f.start();
        f.move();
      });
      expect(f.card.style.translate).toBe('');
      expect(f.nodesRef.current.find((candidate) => candidate.id === f.note.id)?.position).toEqual(f.raw);
      act(() => {
        f.move(f.raw, false);
        f.stop();
      });
      expect(f.kernel.state.getState().items.get(f.note.id)?.position).toEqual(f.raw);
    } finally {
      f.dispose();
    }
  });

  it('preserves a group of dragged nodes on the controlled path and undoes one graph action', async () => {
    const f = await fixture();
    try {
      const event = new MouseEvent('mousedown');
      const nodes = [f.node, f.otherNode];
      const nextOther = { x: f.otherNode.position.x + 360, y: f.otherNode.position.y + 420 };
      const changes = (dragging: boolean) =>
        new NodeChangeset<CanvasFlowNode>([
          { type: 'position', id: f.node.id, position: f.raw, dragging },
          { type: 'position', id: f.otherNode.id, position: nextOther, dragging },
        ]);
      act(() => {
        f.hook.result.current.handleNodeDragStart(event, f.node, nodes);
        f.hook.result.current.handleNodesChange(changes(true));
      });
      expect(f.card.style.translate).toBe('');
      expect(f.nodesRef.current.find((candidate) => candidate.id === f.node.id)?.position).toEqual(f.raw);
      expect(f.nodesRef.current.find((candidate) => candidate.id === f.otherNode.id)?.position).toEqual(
        nextOther,
      );
      act(() => {
        f.hook.result.current.handleNodesChange(changes(false));
        f.hook.result.current.handleNodeDragStop(new MouseEvent('mouseup'), f.node, nodes);
      });
      expect(f.kernel.state.getState().items.get(f.node.id)?.position).toEqual(f.raw);
      expect(f.kernel.state.getState().items.get(f.otherNode.id)?.position).toEqual(nextOther);
      expect(f.kernel.state.undo()).toBe(true);
      expect(f.kernel.state.getState().items.get(f.node.id)?.position).toEqual(f.note.position);
      expect(f.kernel.state.getState().items.get(f.otherNode.id)?.position).toEqual(
        f.otherNode.position,
      );
    } finally {
      f.dispose();
    }
  });
});
