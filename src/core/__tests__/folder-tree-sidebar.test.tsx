import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasItem, CanvasRelation, IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../services/bridge.service';
import { FolderTreeSidebar } from '../shell/FolderTreeSidebar';

function makeFolder(id: string, title: string, sourcePath: string | null, parentGroupId: string | null = null): CanvasItem {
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
    if (command === IPC_COMMANDS.FS_LIST_DRIVES) {
      return {
        drives: [
          { name: 'C:', label: '本地磁盘 (C:)', path: 'C:\\' },
          { name: 'D:', label: '本地磁盘 (D:)', path: 'D:\\' },
        ],
      };
    }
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

describe('FolderTreeSidebar dual tabs', () => {
  afterEach(() => {
    cleanup();
  });

  it('browses system drives, folders, and files on the browser tab', async () => {
    const bridge = createMockBridge({
      'C:\\': [
        {
          id: 'dir-projects',
          name: 'Projects',
          path: 'C:\\Projects',
          kind: 'folder',
          size: 0,
          mtimeMs: 1,
          mimeType: null,
        },
        {
          id: 'file-readme',
          name: 'README.md',
          path: 'C:\\README.md',
          kind: 'file',
          size: 2048,
          mtimeMs: 2,
          mimeType: 'text/markdown',
        },
      ],
    });

    const onOpenSystemFolder = vi.fn();
    const onSelectSystemFile = vi.fn();
    const onPreviewSystemFile = vi.fn();

    render(
      <FolderTreeSidebar
        bridge={bridge}
        items={new Map()}
        relations={new Map()}
        selection={new Set()}
        onSelectFolder={vi.fn()}
        onOpenSystemFolder={onOpenSystemFolder}
        onSelectSystemFile={onSelectSystemFile}
        onPreviewSystemFile={onPreviewSystemFile}
        onExpandSubFolder={vi.fn()}
        onCollapseSubFolder={vi.fn()}
      />,
    );

    // Drives load on default "浏览视图" tab.
    await screen.findByText('本地磁盘 (C:)');
    expect(screen.getByText('本地磁盘 (D:)')).toBeInTheDocument();

    // Expand C:\ to reveal folder and file.
    fireEvent.click(screen.getAllByLabelText('展开驱动器')[0]!);
    await screen.findByText('Projects');
    expect(screen.getByText('README.md')).toBeInTheDocument();

    // Clicking folder opens it on the canvas.
    fireEvent.click(screen.getByText('Projects'));
    expect(onOpenSystemFolder).toHaveBeenCalledWith({
      name: 'Projects',
      path: 'C:\\Projects',
    });

    // Clicking file selects it; preview button previews it.
    fireEvent.click(screen.getByText('README.md'));
    expect(onSelectSystemFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'C:\\README.md' }),
    );
    fireEvent.click(screen.getByLabelText('预览 README.md'));
    expect(onPreviewSystemFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'C:\\README.md' }),
    );
  });

  it('lists canvas folders and expands a selected subfolder on the canvas tree tab', async () => {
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
        onOpenSystemFolder={vi.fn()}
        onSelectSystemFile={vi.fn()}
        onPreviewSystemFile={vi.fn()}
        onExpandSubFolder={onExpandSubFolder}
        onCollapseSubFolder={vi.fn()}
      />,
    );

    // Switch to "画布目录树" tab.
    fireEvent.click(screen.getByRole('tab', { name: /画布目录树/ }));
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
        onOpenSystemFolder={vi.fn()}
        onSelectSystemFile={vi.fn()}
        onPreviewSystemFile={vi.fn()}
        onExpandSubFolder={vi.fn()}
        onCollapseSubFolder={vi.fn()}
      />,
    );

    // All three levels render nested by sourcePath ancestor automatically.
    const rootRow = screen.getByText('项目').closest('.fl-tree-row') as HTMLElement;
    const subRow = screen.getByText('平面设计').closest('.fl-tree-row') as HTMLElement;
    const grandRow = screen.getByText('制作').closest('.fl-tree-row') as HTMLElement;
    expect(Number.parseInt(subRow.style.paddingLeft, 10)).toBeGreaterThan(
      Number.parseInt(rootRow.style.paddingLeft, 10),
    );
    expect(Number.parseInt(grandRow.style.paddingLeft, 10)).toBeGreaterThan(
      Number.parseInt(subRow.style.paddingLeft, 10),
    );

    // Root's lazy subfolders also auto-load on the canvas tree tab.
    await screen.findByText('视频');
  });
});
