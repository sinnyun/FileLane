import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { CanvasItem } from '@shared/domain';
import { FrontendKernel } from '@core/kernel';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import workbenchPlugin from '../feature-folder-workbench';
import { FolderPlacementLayer } from '../workspace-reactflow/components/FolderPlacementLayer';

const live = new Set<FrontendKernel>();
afterEach(() => {
  cleanup();
  for (const kernel of live) kernel.dispose();
  live.clear();
});

function folder(id: string, path: string): CanvasItem {
  return {
    id,
    kind: 'folder',
    title: id.toUpperCase(),
    sourcePath: path,
    archiveSource: null,
    mimeType: null,
    position: { x: 100, y: 100 },
    size: { width: 300, height: 200 },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
  };
}

async function openKernel(withWorkbench = false) {
  const kernel = new FrontendKernel();
  live.add(kernel);
  if (withWorkbench) kernel.registerPlugin(workbenchPlugin);
  await kernel.boot({ loadConfig: false });
  return kernel;
}

it('places a folder node centered at the canvas click and clears placement', async () => {
  const kernel = await openKernel();
  kernel.folderPlacement.arm({
    key: 'node:lazy-design',
    title: '设计稿',
    sourcePath: 'C:/sample/designs',
    canvasItemId: null,
  });
  render(
    <FolderPlacementLayer
      ctx={kernel.ctx}
      screenToFlowPosition={({ x, y }) => ({ x: x - 100, y: y - 50 })}
    />,
  );
  const layer = screen.getByTestId('folder-placement-layer');
  fireEvent.pointerMove(layer, { clientX: 500, clientY: 350 });
  expect(screen.getByText('点击放置到画布')).toBeInTheDocument();
  fireEvent.click(layer, { clientX: 500, clientY: 350, button: 0 });

  expect(kernel.folderPlacement.getPending()).toBeNull();
  expect(screen.queryByTestId('folder-placement-layer')).not.toBeInTheDocument();
  const created = [...kernel.state.getState().items.values()].filter(
    (item) => item.sourcePath === 'C:/sample/designs',
  );
  expect(created).toHaveLength(1);
  expect(created[0]).toMatchObject({
    kind: 'folder',
    title: '设计稿',
    position: { x: 240, y: 195 },
    size: { width: 320, height: 210 },
    metadata: { manual: true, lazyDirectory: true, collapsed: false, sizePolicy: 'manual' },
  });
  expect(kernel.state.getState().selection.has(created[0]!.id)).toBe(true);
});

it('uses the existing main container preview/drop at the pointer and reuses its item resolution', async () => {
  const kernel = await openKernel(true);
  const a = folder('a', 'C:/sample/A');
  const b = folder('b', 'C:/sample/B');
  kernel.state.loadWorkspaceDocument({
    ...kernel.state.toWorkspaceDocument(),
    rootPath: 'C:/sample',
    name: 'sample',
    items: [a, b],
    relations: [],
  });
  const workbench = kernel.ctx.get('folderWorkbench') as FolderWorkbenchService;
  expect(workbench.add(a)).toBe(true);
  kernel.folderPlacement.arm({
    key: 'node:b',
    title: 'B',
    sourcePath: 'C:/sample/B',
    canvasItemId: 'b',
  });
  render(
    <FolderPlacementLayer
      ctx={kernel.ctx}
      screenToFlowPosition={({ x, y }) => ({ x, y })}
    />,
  );
  const layer = screen.getByTestId('folder-placement-layer');
  fireEvent.pointerMove(layer, { clientX: 840, clientY: 320 });
  expect(layer).toHaveAttribute('data-over-workbench', 'true');
  expect(layer).toHaveAttribute('data-can-drop', 'true');
  expect(screen.getByText('点击放入主容器')).toBeInTheDocument();
  fireEvent.click(layer, { clientX: 840, clientY: 320, button: 0 });

  expect(kernel.folderPlacement.getPending()).toBeNull();
  expect(workbench.getPane('b')?.path).toBe('C:/sample/B');
  expect(workbench.managedIds().has('b')).toBe(true);
  expect(kernel.state.getState().items.size).toBe(2);
});

it('drops a newly referenced folder into an empty slot of the main container', async () => {
  const kernel = await openKernel(true);
  const a = folder('a', 'C:/sample/A');
  kernel.state.loadWorkspaceDocument({
    ...kernel.state.toWorkspaceDocument(),
    rootPath: 'C:/sample',
    name: 'sample',
    items: [a],
    relations: [],
  });
  const workbench = kernel.ctx.get('folderWorkbench') as FolderWorkbenchService;
  expect(workbench.add(a)).toBe(true);
  kernel.folderPlacement.arm({
    key: 'node:lazy-c',
    title: 'C',
    sourcePath: 'C:/sample/C',
    canvasItemId: null,
  });
  render(
    <FolderPlacementLayer
      ctx={kernel.ctx}
      screenToFlowPosition={({ x, y }) => ({ x, y })}
    />,
  );
  const layer = screen.getByTestId('folder-placement-layer');
  fireEvent.pointerMove(layer, { clientX: 840, clientY: 320 });
  fireEvent.click(layer, { clientX: 840, clientY: 320, button: 0 });

  expect(kernel.folderPlacement.getPending()).toBeNull();
  expect(workbench.managedIds().size).toBe(2);
  const added = [...kernel.state.getState().items.values()].find(
    (item) => item.sourcePath === 'C:/sample/C',
  );
  expect(added?.kind).toBe('folder');
  expect(workbench.getPane(added!.id)?.path).toBe('C:/sample/C');
});
