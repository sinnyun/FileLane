import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
        onSelectFolder={vi.fn()}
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

    const onSelectFolder = vi.fn();
    const onExpandSubFolder = vi.fn();

    render(
      <FolderTreeSidebar
        bridge={bridge}
        items={items}
        relations={relations}
        selection={new Set()}
        onSelectFolder={onSelectFolder}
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

    // Clicking root folder selects it.
    fireEvent.click(screen.getByText('设计稿'));
    expect(onSelectFolder).toHaveBeenCalledWith('root-1');

    // Clicking materialized subfolder directly expands it on canvas.
    fireEvent.click(screen.getByText('海报'));
    await waitFor(() => {
      expect(onExpandSubFolder).toHaveBeenCalledWith(
        'root-1',
        expect.objectContaining({ id: 'child-1', title: '海报' }),
      );
    });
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
        onSelectFolder={vi.fn()}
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
