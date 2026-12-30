import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasItem, CanvasRelation, IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../services/bridge.service';
import { FolderTreeSidebar } from '../shell/FolderTreeSidebar';

function makeFolder(
  id: string,
  title: string,
  sourcePath: string | null,
  parentGroupId: string | null = null,
): CanvasItem {
  return {
    id,
    kind: 'folder',
    title,
    sourcePath,
    archiveSource: null,
    mimeType: null,
    position: { x: 0, y: 0 },
    size: { width: 320, height: 210 },
    rotation: 0,
    zIndex: 1,
    parentGroupId,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: { manual: true, lazyDirectory: true },
  };
}

function createMockBridge(childrenByPath: Record<string, IndexedEntrySummary[]>): BridgeService {
  const invoke = vi.fn(async (command: string, req?: { parentPath?: string }) => {
    if (command === IPC_COMMANDS.FS_LIST_CHILDREN) {
      const parentPath = req?.parentPath ?? '';
      const entries = childrenByPath[parentPath] ?? [];
      return {
        parentPath,
        entries,
        totalCount: entries.length,
        directFolderCount: entries.filter((e) => e.kind === 'folder').length,
        directFileCount: entries.filter((e) => e.kind !== 'folder').length,
        totalRecursiveCount: entries.length,
      };
    }
    return {};
  });
  return { invoke } as unknown as BridgeService;
}

describe('FolderTreeSidebar', () => {
  afterEach(() => {
    cleanup();
  });

  it('passes the full path when opening a nested lazy folder on the canvas', async () => {
    const root = makeFolder('root', '项目', 'D:\\项目');
    const entry = (name: string, path: string): IndexedEntrySummary => ({
      id: path,
      name,
      path,
      kind: 'folder',
      size: 0,
      mtimeMs: 1,
      mimeType: null,
    });
    const middlePath = 'D:\\项目\\设计';
    const leafPath = `${middlePath}\\制作`;
    const bridge = createMockBridge({
      'D:\\项目': [entry('设计', middlePath)],
      [middlePath]: [entry('制作', leafPath)],
    });
    const onExpandSubFolder = vi.fn();
    render(
      <FolderTreeSidebar
        bridge={bridge}
        items={new Map([[root.id, root]])}
        relations={new Map()}
        selection={new Set()}
        onLocateFolder={vi.fn()}
        onExpandSubFolder={onExpandSubFolder}
        onCollapseSubFolder={vi.fn()}
      />,
    );
    await screen.findByText('设计');
    const middleRow = screen.getByText('设计').closest('.fl-tree-row') as HTMLElement;
    fireEvent.click(middleRow.querySelector('button[aria-label="展开目录"]')!);
    expect(onExpandSubFolder).toHaveBeenCalledWith(
      'root',
      expect.objectContaining({ sourcePath: middlePath }),
    );
    await screen.findByText('制作');
    fireEvent.click(screen.getByRole('button', { name: '展开 制作' }));
    const path = onExpandSubFolder.mock.lastCall?.[2] as CanvasItem[];
    expect(path.map((item) => item.sourcePath)).toEqual(['D:\\项目', middlePath, leafPath]);
    expect(new Set(path.map((item) => item.id)).size).toBe(3);
  });

  it('lists canvas folders by default without a browser tab and expands a selected subfolder', async () => {
    const rootFolder = makeFolder('root-1', '设计稿', 'D:\\Designs');
    const childFolder = makeFolder('child-1', '海报', 'D:\\Designs\\Posters', 'root-1');
    const items = new Map<string, CanvasItem>([
      [rootFolder.id, rootFolder],
      [childFolder.id, childFolder],
    ]);
    const relations = new Map<string, CanvasRelation>();

    const bridge = createMockBridge({
      'D:\\Designs': [
        {
          id: 'lazy-sub-icons',
          name: '图标',
          path: 'D:\\Designs\\Icons',
          kind: 'folder',
          size: 0,
          mtimeMs: 1,
          mimeType: null,
        },
      ],
    });

    const onLocateFolder = vi.fn();
    const onPlaceFolder = vi.fn();
    const onExpandSubFolder = vi.fn();

    render(
      <FolderTreeSidebar
        bridge={bridge}
        items={items}
        relations={relations}
        selection={new Set()}
        onPlaceFolder={onPlaceFolder}
        onLocateFolder={onLocateFolder}
        onExpandSubFolder={onExpandSubFolder}
        onCollapseSubFolder={vi.fn()}
      />,
    );

    expect(screen.queryByRole('tab', { name: /浏览视图/ })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /画布目录树/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByText('设计稿')).toBeInTheDocument();
    expect(screen.getByText('海报')).toBeInTheDocument();

    // Clicking a folder arms quick placement instead of locating or expanding.
    fireEvent.click(screen.getByText('设计稿'));
    expect(onPlaceFolder).toHaveBeenLastCalledWith({
      key: 'node:root-1',
      title: '设计稿',
      sourcePath: 'D:\\Designs',
      canvasItemId: 'root-1',
    });
    expect(onLocateFolder).not.toHaveBeenCalled();

    // Materialized subfolder also arms placement with its existing canvas item.
    fireEvent.click(screen.getByText('海报'));
    expect(onPlaceFolder).toHaveBeenLastCalledWith({
      key: 'node:child-1',
      title: '海报',
      sourcePath: 'D:\\Designs\\Posters',
      canvasItemId: 'child-1',
    });
    expect(onExpandSubFolder).not.toHaveBeenCalled();

    // The explicit subfolder action still expands it on canvas.
    fireEvent.click(screen.getByRole('button', { name: '展开 海报' }));
    expect(onExpandSubFolder).toHaveBeenCalledWith(
      'root-1',
      expect.objectContaining({ id: 'child-1', title: '海报' }),
    );

    // On-canvas folders have a locate action; lazy disk subfolders do not.
    fireEvent.click(screen.getByRole('button', { name: '定位 设计稿' }));
    expect(onLocateFolder).toHaveBeenCalledWith('root-1');
    expect(onPlaceFolder).toHaveBeenCalledTimes(2);
    await screen.findByText('图标');
    expect(screen.queryByRole('button', { name: '定位 图标' })).not.toBeInTheDocument();

    // Clicking a lazy disk subfolder arms placement without an existing canvas id.
    fireEvent.click(screen.getByText('图标'));
    expect(onPlaceFolder).toHaveBeenLastCalledWith({
      key: expect.stringContaining('lazy:root-1:'),
      title: '图标',
      sourcePath: 'D:\\Designs\\Icons',
      canvasItemId: null,
    });
  });

  it('highlights the armed folder and exposes a cancel action', () => {
    const root = makeFolder('root', '项目', 'D:\\Proj');
    const onCancel = vi.fn();
    render(
      <FolderTreeSidebar
        bridge={createMockBridge({})}
        items={new Map([[root.id, root]])}
        relations={new Map()}
        selection={new Set()}
        placementKey="node:root"
        placementTitle="项目"
        onPlaceFolder={vi.fn()}
        onCancelFolderPlacement={onCancel}
        onLocateFolder={vi.fn()}
        onExpandSubFolder={vi.fn()}
        onCollapseSubFolder={vi.fn()}
      />,
    );
    const row = screen.getByText('项目').closest('.fl-tree-row') as HTMLElement;
    expect(row).toHaveClass('is-placing');
    expect(row).toHaveAttribute('data-placing', 'true');
    expect(screen.getByTestId('folder-placement-hint')).toHaveTextContent('放置「项目」');
    fireEvent.click(screen.getByRole('button', { name: '取消放置文件夹' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('nests multi-level subfolders by sourcePath and lazy directory expansion', async () => {
    const root = makeFolder('root', '项目', 'D:\\Proj');
    const sub = makeFolder('sub', '平面设计', 'D:\\Proj\\平面设计');
    const grand = makeFolder('grand', '制作', 'D:\\Proj\\平面设计\\制作');
    const items = new Map<string, CanvasItem>([
      [root.id, root],
      [sub.id, sub],
      [grand.id, grand],
    ]);

    const bridge = createMockBridge({
      'D:\\Proj': [
        {
          id: 'dir-design',
          name: '平面设计',
          path: 'D:\\Proj\\平面设计',
          kind: 'folder',
          size: 0,
          mtimeMs: 1,
          mimeType: null,
        },
        {
          id: 'dir-video',
          name: '视频',
          path: 'D:\\Proj\\视频',
          kind: 'folder',
          size: 0,
          mtimeMs: 1,
          mimeType: null,
        },
      ],
    });

    render(
      <FolderTreeSidebar
        bridge={bridge}
        items={items}
        relations={new Map()}
        selection={new Set()}
        activeTab="canvas"
        onLocateFolder={vi.fn()}
        onExpandSubFolder={vi.fn()}
        onCollapseSubFolder={vi.fn()}
      />,
    );

    const rootRow = screen.getByText('项目').closest('.fl-tree-row') as HTMLElement;
    const subRow = screen.getByText('平面设计').closest('.fl-tree-row') as HTMLElement;
    const grandRow = screen.getByText('制作').closest('.fl-tree-row') as HTMLElement;
    expect(Number.parseInt(subRow.style.paddingLeft, 10)).toBeGreaterThan(
      Number.parseInt(rootRow.style.paddingLeft, 10),
    );
    expect(Number.parseInt(grandRow.style.paddingLeft, 10)).toBeGreaterThan(
      Number.parseInt(subRow.style.paddingLeft, 10),
    );

    await screen.findByText('视频');
  });
});
