import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  AddressBreadcrumbBar,
  BrowserWorkspace,
  BROWSER_WORKSPACE_STORAGE_KEY,
  FileBrowserView,
  FrontendKernel,
  canNavigateBack,
  canNavigateForward,
  createNavigationHistory,
  getCurrentHistoryPath,
  navigateHistoryBack,
  navigateHistoryForward,
  navigateHistoryToIndex,
  pushNavigationHistory,
  type FileBrowserItem,
} from '../index';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('navigation history helpers', () => {
  it('supports push, dedup, back, forward, branch truncation, and jump-to-index', () => {
    let h = createNavigationHistory('C:\\');
    expect(getCurrentHistoryPath(h)).toBe('C:\\');
    expect(canNavigateBack(h)).toBe(false);
    expect(canNavigateForward(h)).toBe(false);

    // Consecutive duplicate (case/slash normalized) is ignored
    h = pushNavigationHistory(h, 'c:/');
    expect(h.entries).toHaveLength(1);

    h = pushNavigationHistory(h, 'C:\\Work');
    h = pushNavigationHistory(h, 'C:\\Work\\Design');
    expect(h.entries).toHaveLength(3);
    expect(canNavigateBack(h)).toBe(true);

    h = navigateHistoryBack(h);
    expect(getCurrentHistoryPath(h)).toBe('C:\\Work');
    expect(canNavigateForward(h)).toBe(true);

    // Pushing from middle truncates forward branch
    h = pushNavigationHistory(h, 'C:\\Work\\Docs');
    expect(h.entries).toEqual(['C:\\', 'C:\\Work', 'C:\\Work\\Docs']);
    expect(canNavigateForward(h)).toBe(false);

    h = navigateHistoryToIndex(h, 0);
    expect(getCurrentHistoryPath(h)).toBe('C:\\');
    h = navigateHistoryForward(h);
    expect(getCurrentHistoryPath(h)).toBe('C:\\Work');
  });
});

describe('AddressBreadcrumbBar', () => {
  it('handles navigation buttons, breadcrumb clicks, subfolder dropdown, and editable path', async () => {
    const onGoBack = vi.fn();
    const onGoForward = vi.fn();
    const onGoUp = vi.fn();
    const onRefresh = vi.fn();
    const onNavigate = vi.fn();
    const onListSubfolders = vi.fn().mockResolvedValue([
      { label: 'Design', path: 'D:\\Work\\Design' },
      { label: 'Video', path: 'D:\\Work\\Video' },
    ]);

    render(
      <AddressBreadcrumbBar
        currentPath={'D:\\Work\\Design'}
        breadcrumbs={[
          { label: 'D:', path: 'D:\\' },
          { label: 'Work', path: 'D:\\Work' },
          { label: 'Design', path: 'D:\\Work\\Design' },
        ]}
        canGoBack={true}
        canGoForward={true}
        canGoUp={true}
        historyEntries={['D:\\', 'D:\\Work', 'D:\\Work\\Design']}
        historyIndex={2}
        onGoBack={onGoBack}
        onGoForward={onGoForward}
        onGoUp={onGoUp}
        onRefresh={onRefresh}
        onNavigate={onNavigate}
        onSelectHistoryIndex={vi.fn()}
        onListSubfolders={onListSubfolders}
      />,
    );

    fireEvent.click(screen.getByLabelText('返回上一页'));
    expect(onGoBack).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText('前进'));
    expect(onGoForward).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText('上级文件夹'));
    expect(onGoUp).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText('刷新'));
    expect(onRefresh).toHaveBeenCalledOnce();

    // Subfolder dropdown on breadcrumb separator
    fireEvent.click(screen.getByLabelText('展开 Work 子文件夹'));
    expect(onListSubfolders).toHaveBeenCalledWith('D:\\Work');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Video' }));
    expect(onNavigate).toHaveBeenCalledWith('D:\\Work\\Video');

    // Click-to-edit address bar
    fireEvent.click(screen.getByTitle('D:\\Work\\Design'));
    const input = screen.getByLabelText('地址栏路径');
    fireEvent.change(input, { target: { value: 'D:\\Photos' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledWith('D:\\Photos');
  });
});

describe('FileBrowserView', () => {
  const sampleItems: FileBrowserItem[] = [
    {
      id: 'dir-a',
      name: 'Assets',
      path: 'D:\\Demo\\Assets',
      isDir: true,
      size: 0,
      mtimeMs: 1700000000000,
      ext: '',
      category: 'folder',
    },
    {
      id: 'file-b',
      name: 'report.pdf',
      path: 'D:\\Demo\\report.pdf',
      isDir: false,
      size: 2048,
      mtimeMs: 1700000100000,
      ext: 'pdf',
      category: 'document',
    },
    {
      id: 'file-a',
      name: 'alpha.png',
      path: 'D:\\Demo\\alpha.png',
      isDir: false,
      size: 512,
      mtimeMs: 1700000200000,
      ext: 'png',
      category: 'image',
    },
  ];

  it('switches view modes, filters by query, supports multi-select and inline rename', async () => {
    const onRenameItem = vi.fn();
    const onQuickLook = vi.fn();

    render(
      <FileBrowserView
        items={sampleItems}
        onRenameItem={onRenameItem}
        onQuickLook={onQuickLook}
      />,
    );

    // Status bar shows totals
    expect(screen.getByTestId('fb-statusbar').textContent).toContain('3 项');

    // Switch to Grid view and back to Details view
    fireEvent.click(screen.getByRole('button', { name: '网格' }));
    expect(screen.getByLabelText('文件大小缩放')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '详情' }));
    expect(screen.getByRole('table')).toBeInTheDocument();

    // Filter with search input
    const search = screen.getByPlaceholderText('搜索文件、文件夹…');
    fireEvent.change(search, { target: { value: 'alpha' } });
    expect(screen.getByText('alpha.png')).toBeInTheDocument();
    expect(screen.queryByText('report.pdf')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: '' } });

    // Click row to select, Space for QuickLook, F2 for inline rename
    const alphaRow = screen.getByText('alpha.png').closest('tr')!;
    fireEvent.click(alphaRow);
    expect(alphaRow).toHaveClass('is-selected');

    const scrollSurface = alphaRow.closest('.fl-fb-scroll')!;
    fireEvent.keyDown(scrollSurface, { key: ' ' });
    expect(onQuickLook).toHaveBeenCalledWith(expect.objectContaining({ id: 'file-a' }));

    fireEvent.keyDown(scrollSurface, { key: 'F2' });
    const renameInput = await screen.findByDisplayValue('alpha.png');
    fireEvent.change(renameInput, { target: { value: 'beta.png' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    await waitFor(() => {
      expect(onRenameItem).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'file-a' }),
        'beta.png',
      );
    });
  });
});

describe('BrowserWorkspace (OneCommander layout)', () => {
  it('supports dual panes, tabs, Miller columns, favorites, create folder, and cross-pane transfer', async () => {
    localStorage.removeItem(BROWSER_WORKSPACE_STORAGE_KEY);
    const kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const fsMap: Record<string, IndexedEntrySummary[]> = {
      'D:\\': [
        {
          id: 'd-work',
          name: 'Work',
          path: 'D:\\Work',
          kind: 'folder',
          size: 0,
          mtimeMs: 1700000000000,
          mimeType: null,
        },
        {
          id: 'd-notes',
          name: 'notes.txt',
          path: 'D:\\notes.txt',
          kind: 'file',
          size: 120,
          mtimeMs: 1700000001000,
          mimeType: 'text/plain',
        },
      ],
      'D:\\Work': [
        {
          id: 'w-spec',
          name: 'spec.md',
          path: 'D:\\Work\\spec.md',
          kind: 'file',
          size: 340,
          mtimeMs: 1700000002000,
          mimeType: 'text/markdown',
        },
      ],
    };

    const copyMock = vi.fn().mockResolvedValue({ newPath: 'D:\\Work\\notes.txt' });
    const createDirMock = vi.fn().mockResolvedValue({ created: true, path: 'D:\\NewFolder' });
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_DRIVES, async () => ({
      drives: [{ name: 'D:', path: 'D:\\', label: '本地磁盘 (D:)' }],
    }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, async (req) => {
      const entries = fsMap[req.parentPath] ?? [];
      return {
        parentPath: req.parentPath,
        entries,
        totalCount: entries.length,
        directFolderCount: entries.filter((e) => e.kind === 'folder').length,
        directFileCount: entries.filter((e) => e.kind !== 'folder').length,
        totalRecursiveCount: entries.length,
      };
    });
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_COPY_ENTRY, copyMock);
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_CREATE_DIR, createDirMock);

    const onPromoteToProject = vi.fn();

    try {
      render(
        <BrowserWorkspace kernel={kernel} onPromoteToProject={onPromoteToProject} />,
      );

      // Dual panes bootstrap to D:\
      const leftPane = await screen.findByTestId('bw-pane-left');
      const rightPane = screen.getByTestId('bw-pane-right');
      await waitFor(() => {
        expect(within(leftPane).getByText('notes.txt')).toBeInTheDocument();
        expect(within(rightPane).getByText('notes.txt')).toBeInTheDocument();
      });

      // Navigate right pane into Work
      fireEvent.doubleClick(within(rightPane).getByText('Work'));
      await waitFor(() => {
        expect(within(rightPane).getByText('spec.md')).toBeInTheDocument();
      });

      // Select notes.txt in left pane and copy to opposite (right) pane
      fireEvent.click(within(leftPane).getByText('notes.txt'));
      fireEvent.click(screen.getAllByRole('button', { name: '复制到对侧' })[0]!);
      await waitFor(() => {
        expect(copyMock).toHaveBeenCalledWith({
          sourcePath: 'D:\\notes.txt',
          targetDir: 'D:\\Work',
        });
      });

      // Open a new tab in left pane
      fireEvent.click(within(leftPane).getByLabelText('新建标签页'));
      expect(within(leftPane).getAllByRole('tab')).toHaveLength(2);

      // Favorite current folder in left pane
      fireEvent.click(within(leftPane).getByLabelText('收藏当前文件夹'));
      expect(screen.getByLabelText('取消收藏 D:')).toBeInTheDocument();

      // Create folder via dialog
      fireEvent.click(screen.getByRole('button', { name: '新建文件夹' }));
      const dialog = screen.getByRole('dialog', { name: '新建文件夹' });
      const input = within(dialog).getByPlaceholderText('输入文件夹名称…');
      fireEvent.change(input, { target: { value: 'NewFolder' } });
      fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
      await waitFor(() => {
        expect(createDirMock).toHaveBeenCalledWith({
          parentPath: 'D:\\',
          name: 'NewFolder',
        });
      });

      // Switch to Miller Columns view
      fireEvent.click(screen.getByRole('button', { name: '分栏列' }));
      expect(await screen.findByTestId('bw-miller-columns')).toBeInTheDocument();

      // Promote to project button (command bar)
      fireEvent.click(screen.getAllByRole('button', { name: '设为项目' })[0]!);
      expect(onPromoteToProject).toHaveBeenCalledWith('D:\\');
    } finally {
      cleanup();
      await kernel.dispose();
    }
  });
});
