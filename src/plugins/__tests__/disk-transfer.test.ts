import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem } from '@shared/domain';
import type { CanvasFlowNode } from '../workspace-reactflow/types';
import { useCanvasDragSync } from '../workspace-reactflow/components/useCanvasDragSync';

it.each(['copy', 'move', 'conflict'])('folder drop handles %s', async (mode) => {
  const kernel = new FrontendKernel();
  await kernel.boot({ loadConfig: false });
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  const file: CanvasItem = {
    id: 'f',
    title: 'Canvas label',
    kind: 'file',
    sourcePath: 'C:/a/f.png',
    archiveSource: null,
    mimeType: null,
    displayUrl: null,
    loadedLod: 'lod0',
    position: { x: 0, y: 0 },
    size: { width: 40, height: 40 },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    metadata: {},
  };
  const target = {
    ...file,
    id: 'b',
    kind: 'folder' as const,
    sourcePath: 'C:/b',
    position: { x: 200, y: 200 },
    size: { width: 300, height: 300 },
  };
  kernel.state.commitGraph({ upserts: [file, target] });
  const newPath = 'C:/b/f.png';
  const copy = vi.fn(() => ({ newPath }));
  const move = vi.fn(() => {
    if (mode === 'conflict') throw new Error('exists');
    return { moved: true, newPath, oldPath: 'C:/a/f.png', simulated: false };
  });
  kernel.bridge.setMockHandler('fs:copy-entry', copy);
  kernel.bridge.setMockHandler('fs:move-entry', move);
  const node = { id: 'f', position: { x: 210, y: 210 } } as CanvasFlowNode;
  const hook = renderHook(() =>
    useCanvasDragSync({
      ctx: kernel.ctx,
      nodesRef: { current: [node] },
      activeDragIdsRef: { current: new Set() },
      dragSnapCacheRef: { current: null },
      trackConstraint: false,
      commitNodes: vi.fn(),
      setGuides: vi.fn(),
      setSelectedEdgeId: vi.fn(),
      setDropTargetFolderId: vi.fn(),
    }),
  );
  try {
    await act(async () => {
      const event = new MouseEvent('mouseup', { ctrlKey: mode === 'copy' });
      hook.result.current.handleNodeDragStop(event, node, [node]);
      expect(kernel.state.getState().relations.size).toBe(0);
    });
    expect(copy).toHaveBeenCalledTimes(mode === 'copy' ? 1 : 0);
    expect(move).toHaveBeenCalledTimes(mode === 'copy' ? 0 : 1);
    const state = kernel.state.getState();
    expect(state.items.get('f')?.sourcePath).toBe(mode === 'move' ? newPath : file.sourcePath);
    expect(state.relations.size).toBe(mode === 'move' ? 1 : 0);
    expect(state.items.get('b')?.metadata.scanRevision).toBe(mode === 'conflict' ? undefined : 1);
  } finally {
    hook.unmount();
    kernel.dispose();
  }
});
