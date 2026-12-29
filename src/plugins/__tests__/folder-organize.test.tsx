import { useSyncExternalStore } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import workbenchPlugin from '../feature-folder-workbench';
import { FolderNode } from '../workspace-reactflow/components/nodes/FolderNode';
import {
  EMPTY_WORKSPACE_ACTIONS,
  WorkspaceActionsContext,
  type WorkspaceActions,
} from '../workspace-reactflow/types/workspaceActions';
import {
  groupFolderItems,
  readFolderGroupBy,
  readFolderSortBy,
  readFolderSortDir,
  sortFolderItems,
} from '../workspace-reactflow/logic/folderOrganization';

afterEach(cleanup);

function makeItem(
  id: string,
  overrides: Partial<CanvasItem> & { sizeBytes?: number; mtimeMs?: number; folderDisplayPath?: string } = {},
): CanvasItem {
  const { sizeBytes, mtimeMs, folderDisplayPath, metadata, ...rest } = overrides;
  return {
    id,
    kind: rest.kind ?? 'file',
    title: rest.title ?? id,
    sourcePath: rest.sourcePath ?? `C:/proj/${rest.title ?? id}`,
    archiveSource: null,
    mimeType: null,
    position: { x: 0, y: 0 },
    size: { width: 480, height: 320 },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {
      ...(sizeBytes !== undefined ? { size: sizeBytes } : {}),
      ...(mtimeMs !== undefined ? { mtimeMs } : {}),
      ...(folderDisplayPath ? { folderDisplayPath } : {}),
      ...metadata,
    },
    ...rest,
  };
}

describe('folderOrganization pure helpers', () => {
  it('reads defaults and rejects invalid metadata values', () => {
    expect(readFolderGroupBy({})).toBe('none');
    expect(readFolderGroupBy({ groupBy: 'invalid' })).toBe('none');
    expect(readFolderGroupBy({ groupBy: 'type' })).toBe('type');

    expect(readFolderSortBy({})).toBe('name');
    expect(readFolderSortBy({ sortBy: 'unknown' })).toBe('name');
    expect(readFolderSortBy({ sortBy: 'size' })).toBe('size');

    expect(readFolderSortDir({})).toBe('asc');
    expect(readFolderSortDir({ sortDir: 'sideways' })).toBe('asc');
    expect(readFolderSortDir({ sortDir: 'desc' })).toBe('desc');
  });

  it('keeps directories first and sorts by name, size, mtime, and type', () => {
    const dirB = makeItem('dir-b', { kind: 'folder', title: 'B-Dir' });
    const dirA = makeItem('dir-a', { kind: 'folder', title: 'A-Dir' });
    const imgSmallOld = makeItem('img', {
      kind: 'image',
      title: 'photo.png',
      sizeBytes: 100,
      mtimeMs: 1_000,
    });
    const docBigNew = makeItem('doc', {
      kind: 'file',
      title: 'report.pdf',
      sizeBytes: 9_000,
      mtimeMs: 5_000,
    });
    const zipMid = makeItem('zip', {
      kind: 'archive',
      title: 'bundle.zip',
      sizeBytes: 2_000,
      mtimeMs: 3_000,
    });
    const input = [zipMid, dirB, docBigNew, dirA, imgSmallOld];

    expect(sortFolderItems(input, 'name', 'asc').map((x) => x.id)).toEqual([
      'dir-a',
      'dir-b',
      'zip',
      'img',
      'doc',
    ]);
    expect(sortFolderItems(input, 'size', 'desc').map((x) => x.id)).toEqual([
      'dir-a',
      'dir-b',
      'doc',
      'zip',
      'img',
    ]);
    expect(sortFolderItems(input, 'mtime', 'desc').map((x) => x.id)).toEqual([
      'dir-a',
      'dir-b',
      'doc',
      'zip',
      'img',
    ]);
    expect(sortFolderItems(input, 'type', 'asc').map((x) => x.id)).toEqual([
      'dir-a',
      'dir-b',
      'zip',
      'doc',
      'img',
    ]);
  });

  it('groups items by type, time, name initial, and folder path', () => {
    const now = new Date(2026, 11, 29, 14, 0, 0);
    const todayMs = new Date(2026, 11, 29, 10, 0, 0).getTime();
    const earlierMs = new Date(2024, 2, 1, 10, 0, 0).getTime();

    const items = [
      makeItem('f1', {
        kind: 'image',
        title: 'alpha.png',
        sourcePath: 'C:/Root/alpha.png',
        sizeBytes: 1024,
        mtimeMs: todayMs,
      }),
      makeItem('f2', {
        kind: 'file',
        title: '99-note.md',
        sourcePath: 'C:/Root/Docs/99-note.md',
        sizeBytes: 512,
        mtimeMs: earlierMs,
      }),
    ];

    const byType = groupFolderItems(items, 'type', 'C:/Root', now);
    expect(byType.map((b) => [b.title, b.items.length, b.totalBytes])).toEqual([
      ['图片', 1, 1024],
      ['文档', 1, 512],
    ]);

    const byTime = groupFolderItems(items, 'time', 'C:/Root', now);
    expect(byTime.map((b) => b.title)).toEqual(['今天', '更早']);

    const byName = groupFolderItems(items, 'name', 'C:/Root', now);
    expect(byName.map((b) => b.title)).toEqual(['0-9', 'A']);

    const byFolder = groupFolderItems(items, 'folder', 'C:/Root', now);
    expect(byFolder.map((b) => [b.title, b.items.map((x) => x.id)])).toEqual([
      ['根目录', ['f1']],
      ['Docs', ['f2']],
    ]);
  });
});

describe('FolderNode grouping and sorting UI', () => {
  it('supports independent per-folder sort and group modes with collapsible group headings', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const folderA = makeItem('A', {
      kind: 'folder',
      title: '素材A',
      sourcePath: 'C:/Workspace/A',
      metadata: { sizePolicy: 'manual', viewMode: 'grid' },
    });
    const folderB = makeItem('B', {
      kind: 'folder',
      title: '素材B',
      sourcePath: 'C:/Workspace/B',
      position: { x: 600, y: 0 },
      metadata: { sizePolicy: 'manual', viewMode: 'list' },
    });
    kernel.state.commitGraph({ upserts: [folderA, folderB] });

    const childrenA = [
      makeItem('a-img', {
        kind: 'image',
        title: 'b-cover.png',
        sourcePath: 'C:/Workspace/A/b-cover.png',
        sizeBytes: 2048,
        mtimeMs: 2_000,
      }),
      makeItem('a-doc', {
        kind: 'file',
        title: 'a-spec.pdf',
        sourcePath: 'C:/Workspace/A/a-spec.pdf',
        sizeBytes: 8192,
        mtimeMs: 9_000,
      }),
      makeItem('a-sub', {
        kind: 'folder',
        title: 'Sub',
        sourcePath: 'C:/Workspace/A/Sub',
      }),
    ];
    const childrenB = [
      makeItem('b-1', { kind: 'file', title: 'one.txt', sourcePath: 'C:/Workspace/B/one.txt', sizeBytes: 100 }),
    ];

    const update = vi.fn(
      (id: string, patch: Record<string, string | number | boolean | null | undefined>) => {
        const old = kernel.state.getState().items.get(id)!;
        const metadata = { ...old.metadata };
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined || v === null) delete metadata[k];
          else metadata[k] = v;
        }
        kernel.state.commitGraph({ patches: [{ id, metadata }] });
      },
    );

    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      updateItemMetadata: update,
      getGridProject: () => kernel.state.getDocumentEpoch(),
    };

    const subscribe = (fn: () => void) => kernel.state.subscribe(fn);
    function Nodes() {
      const snap = useSyncExternalStore(subscribe, () => kernel.state.getState());
      return (
        <WorkspaceActionsContext.Provider value={actions}>
          <FolderNode item={snap.items.get('A')!} childCount={childrenA.length} childPreviews={childrenA} />
          <FolderNode item={snap.items.get('B')!} childCount={childrenB.length} childPreviews={childrenB} />
        </WorkspaceActionsContext.Provider>
      );
    }

    const ui = render(
      <ReactFlowProvider>
        <Nodes />
      </ReactFlowProvider>,
    );

    try {
      const nodeA = ui.container.querySelector<HTMLElement>('[data-item-id="A"]')!;
      const nodeB = ui.container.querySelector<HTMLElement>('[data-item-id="B"]')!;
      const display = within(nodeA).getByLabelText(/^排列与显示 /);
      expect(display.closest('details')).not.toHaveAttribute('open');
      fireEvent.click(display);
      expect(display.closest('details')).toHaveAttribute('open');
      expect(within(nodeB).getByLabelText(/^排列与显示 /).closest('details')).not.toHaveAttribute('open');

      // Initially preserves incoming order when sort metadata is unset
      const tileNamesA = () =>
        Array.from(nodeA.querySelectorAll('.fl-rf-folder-tile-name')).map((el) => el.textContent);
      expect(tileNamesA()).toEqual(['b-cover.png', 'a-spec.pdf', 'Sub']);

      // Change sortBy to size and toggle desc -> a-spec.pdf (8192) before b-cover.png (2048), folder stays first
      fireEvent.change(within(nodeA).getByLabelText('排序'), { target: { value: 'size' } });
      fireEvent.click(within(nodeA).getByRole('button', { name: '升序' }));
      expect(kernel.state.getState().items.get('A')?.metadata.sortBy).toBe('size');
      expect(kernel.state.getState().items.get('A')?.metadata.sortDir).toBe('desc');
      expect(kernel.state.getState().items.get('B')?.metadata.sortBy).toBeUndefined();
      expect(tileNamesA()).toEqual(['Sub', 'a-spec.pdf', 'b-cover.png']);

      // Switch to asc -> b-cover.png (2048) before a-spec.pdf (8192)
      fireEvent.click(within(nodeA).getByRole('button', { name: '降序' }));
      expect(tileNamesA()).toEqual(['Sub', 'b-cover.png', 'a-spec.pdf']);

      // Group by type -> renders 3 group sections: 文件夹, 图片, 文档
      fireEvent.change(within(nodeA).getByLabelText('分组'), { target: { value: 'type' } });
      const groupHeadings = () =>
        Array.from(nodeA.querySelectorAll<HTMLButtonElement>('.fl-rf-folder-group-heading'));
      expect(groupHeadings().map((el) => el.textContent)).toEqual([
        '文件夹· 1',
        '图片· 1 · 2.0 KB',
        '文档· 1 · 8.0 KB',
      ]);
      expect(within(nodeA).getByRole('button', { name: '折叠全部' })).toBeInTheDocument();

      // Collapse a single group
      fireEvent.click(groupHeadings()[1]!);
      expect(groupHeadings()[1]!.getAttribute('aria-expanded')).toBe('false');
      expect(within(nodeA).queryByText('b-cover.png')).toBeNull();
      expect(within(nodeA).getByText('a-spec.pdf')).toBeInTheDocument();

      // Expand all groups
      fireEvent.click(within(nodeA).getByRole('button', { name: '展开全部' }));
      expect(within(nodeA).getByText('b-cover.png')).toBeInTheDocument();

      // Collapse all groups
      fireEvent.click(within(nodeA).getByRole('button', { name: '折叠全部' }));
      expect(within(nodeA).queryByText('a-spec.pdf')).toBeNull();
      expect(within(nodeA).queryByText('b-cover.png')).toBeNull();

      // Node B remained ungrouped in list view
      expect(nodeB.querySelector('.fl-rf-folder-grouped')).toBeNull();
      expect(within(nodeB).getByLabelText('分组')).toHaveValue('none');
    } finally {
      ui.unmount();
      await kernel.dispose();
    }
  });

  it('recursively loads nested entries when switching a lazy folder node to folder grouping', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const rootFolder = makeItem('lazy-root', {
      kind: 'folder',
      title: 'Work',
      sourcePath: 'D:/Work',
      metadata: { lazyDirectory: true, sizePolicy: 'manual', viewMode: 'grid' },
    });
    kernel.state.commitGraph({ upserts: [rootFolder] });

    const makeEntry = (path: string, kind: IndexedEntrySummary['kind'], size = 0): IndexedEntrySummary => ({
      id: path,
      path,
      name: path.split('/').at(-1)!,
      kind,
      size,
      mtimeMs: 1_000,
      mimeType: null,
    });

    const tree: Record<string, IndexedEntrySummary[]> = {
      'D:/Work': [makeEntry('D:/Work/Docs', 'folder'), makeEntry('D:/Work/root.png', 'image', 400)],
      'D:/Work/Docs': [makeEntry('D:/Work/Docs/readme.txt', 'file', 120)],
    };

    const listFolderChildren = vi.fn(async (parentPath: string) => {
      const entries = tree[parentPath] ?? [];
      return {
        parentPath,
        entries,
        totalCount: entries.length,
        directFolderCount: entries.filter((e) => e.kind === 'folder').length,
        directFileCount: entries.filter((e) => e.kind !== 'folder').length,
        totalRecursiveCount: entries.length,
      };
    });

    const update = vi.fn(
      (id: string, patch: Record<string, string | number | boolean | null | undefined>) => {
        const old = kernel.state.getState().items.get(id)!;
        const metadata = { ...old.metadata };
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined || v === null) delete metadata[k];
          else metadata[k] = v;
        }
        kernel.state.commitGraph({ patches: [{ id, metadata }] });
      },
    );

    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      listFolderChildren,
      updateItemMetadata: update,
    };

    const subscribe = (fn: () => void) => kernel.state.subscribe(fn);
    function View() {
      const snap = useSyncExternalStore(subscribe, () => kernel.state.getState());
      return (
        <WorkspaceActionsContext.Provider value={actions}>
          <FolderNode item={snap.items.get('lazy-root')!} />
        </WorkspaceActionsContext.Provider>
      );
    }

    const ui = render(
      <ReactFlowProvider>
        <View />
      </ReactFlowProvider>,
    );

    try {
      expect(await ui.findByText('root.png')).toBeInTheDocument();
      expect(ui.queryByText('readme.txt')).toBeNull();

      // Switch to folder grouping -> loads Docs/readme.txt under Docs header
      fireEvent.change(ui.getByLabelText('分组'), { target: { value: 'folder' } });
      expect(await ui.findByText('readme.txt')).toBeInTheDocument();
      expect(ui.container.querySelector('[data-folder-group="folder:Docs"]')).not.toBeNull();
      expect(ui.container.querySelector('[data-folder-group="folder:根目录"]')).not.toBeNull();

      // Switch back to ungrouped -> returns to direct children only
      fireEvent.change(ui.getByLabelText('分组'), { target: { value: 'none' } });
      await waitFor(() => expect(ui.queryByText('readme.txt')).toBeNull());
      expect(ui.getByText('root.png')).toBeInTheDocument();
    } finally {
      ui.unmount();
      await kernel.dispose();
    }
  });

  it('clears manual workbench gridItemOrder when changing sort and disables controls when locked', async () => {
    const kernel = new FrontendKernel();
    kernel.registerPlugin(workbenchPlugin);
    await kernel.boot({ loadConfig: false });

    const wbFolder = makeItem('wb-a', {
      kind: 'folder',
      title: 'WB',
      sourcePath: 'C:/wb/A',
      metadata: {
        viewMode: 'grid',
        gridItemOrder: JSON.stringify(['c:/wb/a/z.txt', 'c:/wb/a/a.txt']),
      },
    });
    kernel.state.commitGraph({ upserts: [wbFolder] });
    const wb = kernel.ctx.get('folderWorkbench') as FolderWorkbenchService;
    wb.add(wbFolder);

    const children = [
      makeItem('a', { title: 'a.txt', sourcePath: 'C:/wb/A/a.txt', sizeBytes: 100 }),
      makeItem('z', { title: 'z.txt', sourcePath: 'C:/wb/A/z.txt', sizeBytes: 500 }),
    ];

    const update = vi.fn(
      (id: string, patch: Record<string, string | number | boolean | null | undefined>) => {
        const old = kernel.state.getState().items.get(id)!;
        const metadata = { ...old.metadata };
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined || v === null) delete metadata[k];
          else metadata[k] = v;
        }
        kernel.state.commitGraph({ patches: [{ id, metadata }] });
      },
    );

    const actions: WorkspaceActions = {
      ...EMPTY_WORKSPACE_ACTIONS,
      folderWorkbench: wb,
      updateItemMetadata: update,
      getGridProject: () => kernel.state.getDocumentEpoch(),
    };

    const subscribe = (fn: () => void) => kernel.state.subscribe(fn);
    function View() {
      const snap = useSyncExternalStore(subscribe, () => kernel.state.getState());
      return (
        <WorkspaceActionsContext.Provider value={actions}>
          <FolderNode item={snap.items.get('wb-a')!} childCount={children.length} childPreviews={children} />
        </WorkspaceActionsContext.Provider>
      );
    }

    const ui = render(
      <ReactFlowProvider>
        <View />
      </ReactFlowProvider>,
    );

    try {
      const names = () =>
        Array.from(ui.container.querySelectorAll('.fl-rf-folder-tile-name')).map((el) => el.textContent);
      const header = ui.container.querySelector<HTMLElement>('.fl-rf-folder-header')!;
      const source = header.querySelector<HTMLElement>('.fl-workbench-source')!;
      const display = within(header).getByLabelText(/^排列与显示 /);
      expect(source.title).toBe(wb.getPane('wb-a')?.path);
      expect(source.querySelector('.fl-workbench-depth')).not.toBeNull();
      expect(source.closest('details')).toBeNull();
      expect(display.closest('.fl-rf-folder-header-actions')).not.toBeNull();
      const menuButton = within(header).getByRole('button', { name: '分区操作 WB' });
      expect(menuButton).not.toBeDisabled();
      fireEvent.click(menuButton);
      const menu = ui.getByRole('dialog', { name: 'WB 分区操作' });
      expect(within(menu).getByRole('button', { name: '聚焦' })).toBeInTheDocument();
      fireEvent.keyDown(menu, { key: 'Escape' });
      expect(menuButton).toHaveAttribute('aria-expanded', 'false');
      expect(menuButton).toHaveFocus();
      fireEvent.click(display);
      expect(display.closest('details')).toHaveAttribute('open');
      expect(within(header).getByLabelText('版本显示')).toBeInTheDocument();
      const innerSort = within(header).getByLabelText('排序');
      innerSort.focus();
      fireEvent.keyDown(innerSort, { key: 'Escape' });
      expect(display.closest('details')).not.toHaveAttribute('open');
      expect(display).toHaveFocus();
      fireEvent.click(display);

      // Saved manual order applies initially
      expect(names()).toEqual(['z.txt', 'a.txt']);

      // Selecting sortBy='size' clears manual gridItemOrder and sorts ascending (a.txt then z.txt)
      fireEvent.change(ui.getByLabelText('排序'), { target: { value: 'size' } });
      expect(update).toHaveBeenCalledWith('wb-a', { sortBy: 'size', gridItemOrder: '' });
      expect(names()).toEqual(['a.txt', 'z.txt']);

      // Lock folder -> controls become disabled
      update('wb-a', { locked: true });
      await waitFor(() => {
        expect(ui.getByLabelText('分组')).toBeDisabled();
        expect(ui.getByLabelText('排序')).toBeDisabled();
        expect(ui.getByRole('button', { name: '升序' })).toBeDisabled();
      });
    } finally {
      ui.unmount();
      await kernel.dispose();
    }
  });
});
