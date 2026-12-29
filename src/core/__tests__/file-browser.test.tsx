import { useOperations } from '../file-tools/useFileOperations';
import {
  confirmDelete,
  confirmMove,
  warnExtension,
  extensions,
  shortcuts,
} from '../services/filePreferences';
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { BrowserSidebar } from '../browser-workspace/components/BrowserSidebar';
import { FavoriteManagerModal } from '../browser-workspace/components/FavoriteManagerModal';
import {
  addFavorite,
  createFavoriteGroup,
  deleteFavoriteGroup,
  loadBrowserWorkspaceState,
  moveFavorite,
  moveFavoriteGroup,
  moveFavoriteToGroup,
  renameFavorite,
  renameFavoriteGroup,
  toggleFavoriteGroupCollapsed,
} from '../browser-workspace/logic/store';
import type { BridgeService } from '../services/bridge.service';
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

  it.each(['details', 'grid', 'list', 'masonry', 'justified'] as const)(
    'hands the visible selection to Windows once from %s, preserving internal transfers',
    (viewMode) => {
      const kernel = new FrontendKernel();
      const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
      vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
      const drag = vi.fn().mockResolvedValue(false);
      kernel.bridge.setMockHandler(IPC_COMMANDS.FS_DRAG, drag);
      const move = vi.fn();
      const original = document.elementFromPoint;
      try {
        const props = { ctx: kernel.ctx, bridge: kernel.bridge, viewMode, items: sampleItems, marqueeEnabled: true };
        const view = render(
          <>
            <FileBrowserView {...props} onDropPaths={move} />
            <FileBrowserView {...props} onDropPaths={move} />
          </>,
        );
        const [pane, opposite] = view.container.querySelectorAll('.fl-fb-scroll');
        const file = within(pane as HTMLElement).getByText('report.pdf');
        const other = within(pane as HTMLElement).getByText('alpha.png');
        const dest = within(opposite as HTMLElement).getByText('Assets');
        document.elementFromPoint = () => dest;
        fireEvent.click(other);
        fireEvent.click(file, { ctrlKey: true });
        const point = { buttons: 1, pointerId: 1, clientX: 100, clientY: 80 };
        const down = () => fireEvent.pointerDown(file, { ...point, button: 0 });
        const over = () => fireEvent.pointerMove(window, { ...point, clientX: 160 });
        down();
        fireEvent.pointerMove(window, { ...point, clientX: 101, altKey: true });
        fireEvent.pointerUp(window, point);
        down();
        over();
        fireEvent.keyDown(pane!, { key: 'Escape' });
        fireEvent.pointerUp(window, point);
        expect(move).not.toHaveBeenCalled();
        expect(drag).not.toHaveBeenCalled();
        down();
        over();
        fireEvent.pointerUp(window, { ...point, ctrlKey: true });
        const paths = ['D:\\Demo\\alpha.png', 'D:\\Demo\\report.pdf'];
        expect(move).toHaveBeenCalledWith(paths, 'D:\\Demo\\Assets', 'copy');
        down();
        over();
        fireEvent.pointerMove(window, { ...point, clientX: window.innerWidth + 3 });
        over();
        fireEvent.pointerUp(window, point);
        expect(drag).toHaveBeenCalledExactlyOnceWith({ paths });
        expect(move).toHaveBeenCalledTimes(1);
        expect(document.querySelector('[data-drag-hover], .fl-fb-drag-ghost')).toBeNull();
        const folder = within(pane as HTMLElement).getByText('Assets');
        fireEvent.pointerDown(folder, { ...point, button: 0 });
        fireEvent.pointerMove(window, { ...point, altKey: true, clientX: 130 });
        expect(drag).toHaveBeenLastCalledWith({ paths: ['D:\\Demo\\Assets'] });
      } finally {
        document.elementFromPoint = original;
        platform.mockRestore();
        kernel.dispose();
      }
    },
  );

  it('cancels sensitive file operations before sending commands and always confirms permanent deletion', async () => {
    const kernel = new FrontendKernel();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const invoke = vi.spyOn(kernel.bridge, 'invoke');
    const { result, unmount } = renderHook(() => useOperations(kernel));
    try {
      const file = sampleItems[1]!;
      const ops = result.current.actions;
      confirmDelete.change(true);
      confirmMove.change(true);
      warnExtension.change(true);
      await ops.handleRenameItem(file, 'report.txt');
      await ops.handleTransferPaths([file.path], 'D:/Other', 'move');
      ops.handleDeleteItems([file]);
      confirmDelete.reset();
      ops.handleDeleteItems([file], true);
      expect(confirm).toHaveBeenCalledTimes(4);
      expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('永久删除'));
      for (const cmd of [
        IPC_COMMANDS.FS_RENAME_ENTRY,
        IPC_COMMANDS.FS_MOVE_ENTRY,
        IPC_COMMANDS.FS_DELETE_ENTRY,
      ]) {
        expect(invoke).not.toHaveBeenCalledWith(cmd, expect.anything());
      }
    } finally {
      unmount();
      confirmDelete.reset();
      confirmMove.reset();
      warnExtension.reset();
      await kernel.dispose();
    }
  });

  it('hides extensions only in labels and uses the configured rename shortcut', async () => {
    try {
      extensions.change(false);
      shortcuts.rename.change('Shift+F2');
      render(<FileBrowserView items={sampleItems} onRenameItem={vi.fn()} />);
      const row = screen.getByText('alpha').closest('tr')!;
      fireEvent.click(row);
      fireEvent.keyDown(row, { key: 'F2' });
      expect(screen.queryByDisplayValue('alpha.png')).toBeNull();
      fireEvent.keyDown(row, { key: 'F2', shiftKey: true });
      expect(await screen.findByDisplayValue('alpha.png')).toBeInTheDocument();
    } finally {
      cleanup();
      extensions.reset();
      shortcuts.rename.reset();
    }
  });

  it('keeps sorting, grouping and zoom local to each pane and closes menus before clearing search', () => {
    const ui = render(
      <>
        <FileBrowserView items={sampleItems} />
        <FileBrowserView items={sampleItems} />
      </>,
    );
    const [a, b] = ui.container.querySelectorAll<HTMLElement>('.fl-fb-root');
    const left = within(a!);
    const right = within(b!);
    const sort = left.getByLabelText(/^排序，/);
    fireEvent.click(sort);
    expect(sort.closest('details')).toHaveAttribute('open');
    fireEvent.change(left.getByLabelText('排序'), { target: { value: 'size' } });
    fireEvent.click(left.getByRole('button', { name: '升序' }));
    const grouping = left.getByLabelText(/^分组，/);
    expect(sort.closest('details')).not.toContainElement(left.getByLabelText('分组'));
    expect(grouping.closest('details')).not.toContainElement(left.getByLabelText('排序'));
    fireEvent.pointerDown(grouping);
    fireEvent.click(grouping);
    expect(sort.closest('details')).not.toHaveAttribute('open');
    expect(grouping.closest('details')).toHaveAttribute('open');
    fireEvent.change(left.getByLabelText('分组'), { target: { value: 'type' } });
    expect(sort).toHaveAttribute('aria-label', '排序，大小降序');
    expect(grouping).toHaveAttribute('aria-label', '分组，按类型分组');
    fireEvent.click(left.getByRole('button', { name: '折叠全部' }));
    expect(left.getByRole('button', { name: '展开全部' })).toBeInTheDocument();
    fireEvent.click(left.getByRole('button', { name: '展开全部' }));
    expect(right.getByLabelText('排序')).toHaveValue('name');
    expect(right.getByLabelText('分组')).toHaveValue('none');
    fireEvent.pointerDown(b!);
    expect(sort.closest('details')).not.toHaveAttribute('open');
    expect(grouping.closest('details')).not.toHaveAttribute('open');
    const search = left.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'alpha' } });
    const view = left.getByLabelText(/^视图模式，/);
    fireEvent.click(view);
    for (const button of left.getByRole('group', {name:'视图模式'}).querySelectorAll('button')) {
      expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
    fireEvent.click(left.getByRole('button', { name: '网格' }));
    fireEvent.change(left.getByLabelText('文件大小缩放'), { target: { value: '208' } });
    expect(a!.querySelector<HTMLElement>('.fl-fb-grid')?.style.getPropertyValue('--tile')).toBe('208px');
    expect(right.getByRole('table')).toBeInTheDocument();
    fireEvent.keyDown(left.getByLabelText('文件大小缩放'), { key: 'Escape' });
    expect(view.closest('details')).not.toHaveAttribute('open');
    expect(view).toHaveFocus();
    expect(search).toHaveValue('alpha');
  });

  it('switches view modes, filters by query, supports multi-select and inline rename', async () => {
    const onRenameItem = vi.fn();
    const onQuickLook = vi.fn();

    render(
      <FileBrowserView items={sampleItems} onRenameItem={onRenameItem} onQuickLook={onQuickLook} />,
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
      render(<BrowserWorkspace kernel={kernel} onPromoteToProject={onPromoteToProject} />);

      // Dual panes bootstrap to D:\
      const leftPane = await screen.findByTestId('bw-pane-left');
      const rightPane = screen.getByTestId('bw-pane-right');
      await waitFor(() => {
        expect(within(leftPane).getByText('notes.txt')).toBeInTheDocument();
        expect(within(rightPane).getByText('notes.txt')).toBeInTheDocument();
      });

      // Navigate right pane into Work
      const separator = screen.getByRole('separator', { name: '调整分栏比例' });
      fireEvent.keyDown(separator, { key: 'ArrowRight' });
      expect(separator).toHaveAttribute('aria-valuenow', '55');
      for (let i = 0; i < 8; i++) fireEvent.keyDown(separator, { key: 'ArrowLeft' });
      expect(separator).toHaveAttribute('aria-valuenow', '20');
      fireEvent.doubleClick(separator);
      expect(separator).toHaveAttribute('aria-valuenow', '50');
      const preview = screen.getByRole('complementary', { name: '预览与属性' });
      expect(preview).toHaveTextContent('120 B');
      expect(screen.queryByRole('group', { name: '编辑文件' })).toBeNull();
      fireEvent.mouseDown(rightPane);
      fireEvent.doubleClick(within(rightPane).getByText('Work'));
      await waitFor(() => {
        expect(within(rightPane).getByText('spec.md')).toBeInTheDocument();
        expect(preview).toHaveTextContent('340 B');
      });

      // Select notes.txt in left pane and copy to opposite (right) pane
      fireEvent.mouseDown(leftPane);
      expect(preview).toHaveTextContent('120 B');
      fireEvent.click(within(leftPane).getByText('notes.txt'));
      expect(screen.getByRole('group', { name: '编辑文件' })).toBeInTheDocument();
      fireEvent.click(screen.getByText('双栏操作'));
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

      // Center address bar no longer has an add-favorite button
      expect(within(leftPane).queryByLabelText('收藏当前文件夹')).not.toBeInTheDocument();

      // Create a favorite group in the left sidebar and add current folder directly into it
      const favSection = screen.getByRole('region', { name: '收藏夹' });
      fireEvent.click(within(favSection).getByRole('button', { name: '新建收藏分组' }));
      const groupInput = within(favSection).getByLabelText('新分组名称');
      fireEvent.change(groupInput, { target: { value: '常用' } });
      fireEvent.submit(groupInput.closest('form')!);

      const addToGroupBtn = within(favSection).getByRole('button', {
        name: '将当前文件夹加入分组 常用',
      });
      fireEvent.click(addToGroupBtn);
      expect(within(favSection).getByLabelText('取消收藏 D:')).toBeInTheDocument();
      expect(
        within(favSection).getByRole('button', { name: '当前文件夹已在分组 常用' }),
      ).toBeDisabled();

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

describe('BrowserSidebar quick access', () => {
  it('collapses navigation sections independently and reveals inline group creation', () => {
    const bridge = { invoke: vi.fn(async () => ({ entries: [], drives: [] })) } as unknown as BridgeService;
    render(
      <BrowserSidebar bridge={bridge} activePath="" favorites={[]} recents={['D:/Demo']}
        projects={[]} onNavigate={vi.fn()} onOpenInNewTab={vi.fn()} onRemoveFavorite={vi.fn()}
        onCreateFavoriteGroup={vi.fn()} />
    );
    const favorites = screen.getByRole('button', { name: '收藏夹' });
    const recents = screen.getByRole('button', { name: '最近访问' });
    fireEvent.click(recents);
    fireEvent.click(favorites);
    expect(recents).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Demo')).not.toBeVisible();
    expect(favorites).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: '新建收藏分组' }));
    expect(favorites).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(recents).toHaveAttribute('aria-expanded', 'false');
  });

  it('restores only valid unique sidebar sections from storage', () => {
    localStorage.setItem(BROWSER_WORKSPACE_STORAGE_KEY, JSON.stringify({
      collapsedSections: ['recents', 'drives', 'drives', 42, 'unknown'],
    }));
    expect(loadBrowserWorkspaceState().collapsedSections).toEqual(['drives', 'recents']);
    localStorage.removeItem(BROWSER_WORKSPACE_STORAGE_KEY);
  });

  it('renders desktop, pictures, and downloads shortcuts with active highlight and navigation', async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === IPC_COMMANDS.HOST_LIST_QUICK_ACCESS) {
        return {
          entries: [
            { id: 'desktop', label: '桌面', path: 'C:\\Users\\Demo\\Desktop' },
            { id: 'pictures', label: '图片', path: 'C:\\Users\\Demo\\Pictures' },
            { id: 'downloads', label: '下载', path: 'D:\\Downloads' },
          ],
        };
      }
      if (command === IPC_COMMANDS.FS_LIST_DRIVES) {
        return { drives: [] };
      }
      return {};
    });
    const onNavigate = vi.fn();
    const onOpenInNewTab = vi.fn();

    render(
      <BrowserSidebar
        bridge={{ invoke } as unknown as BridgeService}
        activePath="d:/downloads/"
        favorites={[]}
        recents={[]}
        projects={[]}
        onNavigate={onNavigate}
        onOpenInNewTab={onOpenInNewTab}
        onRemoveFavorite={vi.fn()}
      />,
    );

    const section = await screen.findByRole('region', { name: '快捷入口' });
    const desktopBtn = within(section).getByRole('button', { name: '桌面' });
    const picturesBtn = within(section).getByRole('button', { name: '图片' });
    const downloadsBtn = within(section).getByRole('button', { name: '下载' });

    expect(downloadsBtn).toHaveClass('is-active');
    expect(desktopBtn).not.toHaveClass('is-active');

    fireEvent.click(desktopBtn);
    expect(onNavigate).toHaveBeenCalledWith('C:\\Users\\Demo\\Desktop');

    fireEvent.click(picturesBtn);
    expect(onNavigate).toHaveBeenCalledWith('C:\\Users\\Demo\\Pictures');

    fireEvent(downloadsBtn, new MouseEvent('auxclick', { button: 1, bubbles: true }));
    expect(onOpenInNewTab).toHaveBeenCalledWith('D:\\Downloads');
  });

  it('hides the quick access section when no entries are returned', async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === IPC_COMMANDS.HOST_LIST_QUICK_ACCESS) {
        return { entries: [] };
      }
      if (command === IPC_COMMANDS.FS_LIST_DRIVES) {
        return { drives: [] };
      }
      return {};
    });

    render(
      <BrowserSidebar
        bridge={{ invoke } as unknown as BridgeService}
        activePath=""
        favorites={[]}
        recents={[]}
        projects={[]}
        onNavigate={vi.fn()}
        onOpenInNewTab={vi.fn()}
        onRemoveFavorite={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.HOST_LIST_QUICK_ACCESS, {});
    });
    expect(screen.queryByRole('region', { name: '快捷入口' })).not.toBeInTheDocument();
  });
});

describe('favorites grouping and management', () => {
  it('migrates legacy favorites state and manages groups and item ordering cleanly', () => {
    localStorage.setItem(
      BROWSER_WORKSPACE_STORAGE_KEY,
      JSON.stringify({
        favorites: [
          { path: 'D:\\Design', label: '设计' },
          { path: 'D:\\Orphan', label: '孤立', groupId: 'missing-group' },
        ],
      }),
    );

    const hydrated = loadBrowserWorkspaceState();
    expect(hydrated.favoriteGroups).toEqual([]);
    expect(hydrated.favorites).toEqual([
      { path: 'D:\\Design', label: '设计', groupId: null },
      { path: 'D:\\Orphan', label: '孤立', groupId: null },
    ]);

    const g1Res = createFavoriteGroup([], '工作');
    const g2Res = createFavoriteGroup(g1Res.groups, '素材');
    const g1 = g1Res.created!;
    const g2 = g2Res.created!;

    let groups = renameFavoriteGroup(g2Res.groups, g1.id, '项目');
    expect(groups.map((g) => g.name)).toEqual(['项目', '素材']);

    groups = moveFavoriteGroup(groups, g2.id, 'up');
    expect(groups.map((g) => g.id)).toEqual([g2.id, g1.id]);

    groups = toggleFavoriteGroupCollapsed(groups, g2.id);
    expect(groups[0]!.collapsed).toBe(true);

    let favs = addFavorite([], 'D:\\A', 'A', g1.id);
    favs = addFavorite(favs, 'D:\\B', 'B', g2.id);
    favs = addFavorite(favs, 'D:\\C', 'C', g1.id);
    // Reorder C up within g1 -> swaps with A without affecting B in g2
    favs = moveFavorite(favs, 'D:\\C', 'up');
    expect(favs.map((f) => f.label)).toEqual(['C', 'B', 'A']);

    favs = renameFavorite(favs, 'D:\\C', 'C-重命名');
    expect(favs[0]!.label).toBe('C-重命名');

    favs = moveFavoriteToGroup(favs, 'D:\\B', g1.id);
    expect(favs.find((f) => f.path === 'D:\\B')?.groupId).toBe(g1.id);

    // Deleting a group preserves its favorites as ungrouped
    const deleted = deleteFavoriteGroup(groups, favs, g1.id);
    expect(deleted.groups.map((g) => g.id)).toEqual([g2.id]);
    expect(deleted.favorites.every((f) => f.groupId === null)).toBe(true);
  });

  it('renders grouped favorites, inline group creation, and drag-and-drop in BrowserSidebar', async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === IPC_COMMANDS.HOST_LIST_QUICK_ACCESS) return { entries: [] };
      if (command === IPC_COMMANDS.FS_LIST_DRIVES) return { drives: [] };
      return {};
    });
    const onCreateGroup = vi.fn();
    const onToggleCollapsed = vi.fn();
    const onMoveToGroup = vi.fn();
    const onAddFavoriteToGroup = vi.fn();
    const onOpenManager = vi.fn();

    render(
      <BrowserSidebar
        bridge={{ invoke } as unknown as BridgeService}
        activePath={'D:\\Work'}
        favorites={[
          { path: 'D:\\Work', label: '工作区', groupId: 'g-work' },
          { path: 'D:\\Inbox', label: '收件箱', groupId: null },
        ]}
        favoriteGroups={[
          { id: 'g-work', name: '常用项目', collapsed: false },
          { id: 'g-empty', name: '归档', collapsed: false },
        ]}
        recents={[]}
        projects={[]}
        onNavigate={vi.fn()}
        onOpenInNewTab={vi.fn()}
        onRemoveFavorite={vi.fn()}
        onAddFavoriteToGroup={onAddFavoriteToGroup}
        onCreateFavoriteGroup={onCreateGroup}
        onToggleFavoriteGroupCollapsed={onToggleCollapsed}
        onMoveFavoriteToGroup={onMoveToGroup}
        onOpenFavoriteManager={onOpenManager}
      />,
    );

    const favSection = await screen.findByRole('region', { name: '收藏夹' });
    expect(within(favSection).getByText('常用项目')).toBeInTheDocument();
    expect(within(favSection).getByText('归档')).toBeInTheDocument();
    expect(within(favSection).getByText('未分组')).toBeInTheDocument();
    expect(within(favSection).getByText('工作区')).toBeInTheDocument();
    expect(within(favSection).getByText('收件箱')).toBeInTheDocument();

    // Active path is already in g-work so its + button is disabled
    expect(
      within(favSection).getByRole('button', { name: '当前文件夹已在分组 常用项目' }),
    ).toBeDisabled();

    // Adding active path to another group or ungrouped works directly from group header
    fireEvent.click(within(favSection).getByRole('button', { name: '将当前文件夹加入分组 归档' }));
    expect(onAddFavoriteToGroup).toHaveBeenCalledWith('D:\\Work', 'g-empty');
    fireEvent.click(within(favSection).getByRole('button', { name: '将当前文件夹加入未分组' }));
    expect(onAddFavoriteToGroup).toHaveBeenCalledWith('D:\\Work', null);

    fireEvent.click(within(favSection).getByRole('button', { name: /^常用项目/ }));
    expect(onToggleCollapsed).toHaveBeenCalledWith('g-work');

    fireEvent.click(within(favSection).getByRole('button', { name: '新建收藏分组' }));
    const groupInput = within(favSection).getByLabelText('新分组名称');
    fireEvent.change(groupInput, { target: { value: '参考资料' } });
    fireEvent.keyDown(groupInput, { key: 'Enter' });
    fireEvent.submit(groupInput.closest('form')!);
    expect(onCreateGroup).toHaveBeenCalledWith('参考资料');

    // Drag ungrouped favorite into empty group
    const dataMap = new Map<string, string>();
    const dataTransfer = {
      types: ['application/x-filelane-fav-path'],
      dropEffect: 'move',
      effectAllowed: 'move',
      setData: (k: string, v: string) => dataMap.set(k, v),
      getData: (k: string) => dataMap.get(k) ?? '',
    };
    const inboxRow = within(favSection).getByText('收件箱').closest('.fl-bw-nav-row')!;
    const archiveHeader = within(favSection).getByRole('button', { name: /^归档/ });
    fireEvent.dragStart(inboxRow, { dataTransfer });
    fireEvent.dragOver(archiveHeader, { dataTransfer });
    fireEvent.drop(archiveHeader, { dataTransfer });
    expect(onMoveToGroup).toHaveBeenCalledWith('D:\\Inbox', 'g-empty');

    fireEvent.click(within(favSection).getByRole('button', { name: '管理收藏夹与分组' }));
    expect(onOpenManager).toHaveBeenCalledTimes(1);
  });

  it('supports managing groups and favorites inside FavoriteManagerModal', () => {
    const onCreateGroup = vi.fn();
    const onRenameGroup = vi.fn();
    const onDeleteGroup = vi.fn();
    const onMoveGroup = vi.fn();
    const onAddFavorite = vi.fn();
    const onRenameFavorite = vi.fn();
    const onMoveFavoriteToGroup = vi.fn();
    const onMoveFavorite = vi.fn();
    const onRemoveFavorite = vi.fn();

    render(
      <FavoriteManagerModal
        favorites={[
          { path: 'D:\\Brand', label: '品牌', groupId: 'g1' },
          { path: 'D:\\Ref', label: '参考', groupId: null },
        ]}
        favoriteGroups={[
          { id: 'g1', name: '项目', collapsed: false },
          { id: 'g2', name: '素材', collapsed: false },
        ]}
        activePath={'D:\\Current'}
        onClose={vi.fn()}
        onAddFavorite={onAddFavorite}
        onRemoveFavorite={onRemoveFavorite}
        onRenameFavorite={onRenameFavorite}
        onMoveFavoriteToGroup={onMoveFavoriteToGroup}
        onMoveFavorite={onMoveFavorite}
        onCreateGroup={onCreateGroup}
        onRenameGroup={onRenameGroup}
        onDeleteGroup={onDeleteGroup}
        onMoveGroup={onMoveGroup}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: '管理收藏夹' });

    // Create group
    const newGroupInput = within(dialog).getByPlaceholderText('输入新分组名称…');
    fireEvent.change(newGroupInput, { target: { value: '交付' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '新建分组' }));
    expect(onCreateGroup).toHaveBeenCalledWith('交付');

    // Rename group
    fireEvent.click(within(dialog).getByRole('button', { name: '重命名分组 项目' }));
    const editGroupInput = within(dialog).getByLabelText('编辑分组 项目');
    fireEvent.change(editGroupInput, { target: { value: '重点项目' } });
    fireEvent.keyDown(editGroupInput, { key: 'Enter' });
    expect(onRenameGroup).toHaveBeenCalledWith('g1', '重点项目');

    // Reorder and delete group
    fireEvent.click(within(dialog).getByRole('button', { name: '下移分组 项目' }));
    expect(onMoveGroup).toHaveBeenCalledWith('g1', 'down');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除分组 素材' }));
    expect(onDeleteGroup).toHaveBeenCalledWith('g2');

    // Quick add current directory into selected group
    fireEvent.change(within(dialog).getByLabelText('收藏目标分组'), { target: { value: 'g1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '收藏当前目录' }));
    expect(onAddFavorite).toHaveBeenCalledWith('D:\\Current', 'Current', 'g1');

    // Move favorite between groups
    fireEvent.change(within(dialog).getByLabelText('参考 所属分组'), { target: { value: 'g1' } });
    expect(onMoveFavoriteToGroup).toHaveBeenCalledWith('D:\\Ref', 'g1');

    // Rename and remove favorite
    fireEvent.click(within(dialog).getByRole('button', { name: '重命名收藏 品牌' }));
    const editFavInput = within(dialog).getByLabelText('编辑收藏名称 品牌');
    fireEvent.change(editFavInput, { target: { value: '主品牌' } });
    fireEvent.keyDown(editFavInput, { key: 'Enter' });
    expect(onRenameFavorite).toHaveBeenCalledWith('D:\\Brand', '主品牌');

    fireEvent.click(within(dialog).getByRole('button', { name: '移除收藏 参考' }));
    expect(onRemoveFavorite).toHaveBeenCalledWith('D:\\Ref');
  });
});

describe('BrowserSidebar drive categories', () => {
  it('groups drives into local, network, and virtual sections with real names', async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === IPC_COMMANDS.HOST_LIST_QUICK_ACCESS) {
        return { entries: [] };
      }
      if (command === IPC_COMMANDS.FS_LIST_DRIVES) {
        return {
          drives: [
            {
              name: 'C:',
              path: 'C:\\',
              label: '系统 (C:)',
              kind: 'local',
              fs: 'NTFS',
              removable: false,
            },
            { name: 'E:', path: 'E:\\', label: '素材U盘 (E:)', removable: true },
            {
              name: 'Z:',
              path: 'Z:\\',
              label: 'media (\\\\nas) (Z:)',
              kind: 'network',
              fs: 'NTFS',
            },
            { name: 'R:', path: 'R:\\', label: '虚拟磁盘 (R:)', kind: 'virtual', fs: 'WinFsp' },
          ],
        };
      }
      return {};
    });

    const onNavigate = vi.fn();
    render(
      <BrowserSidebar
        bridge={{ invoke } as unknown as BridgeService}
        activePath={'C:\\'}
        favorites={[]}
        recents={[]}
        projects={[]}
        onNavigate={onNavigate}
        onOpenInNewTab={vi.fn()}
        onRemoveFavorite={vi.fn()}
      />,
    );

    const localGroup = await screen.findByRole('group', { name: '本地驱动器' });
    const networkGroup = screen.getByRole('group', { name: '网络驱动器' });
    const virtualGroup = screen.getByRole('group', { name: '虚拟驱动器' });

    expect(within(localGroup).getByRole('button', { name: '系统 (C:)' })).toBeInTheDocument();
    // Legacy entry without kind falls back to local
    expect(within(localGroup).getByRole('button', { name: '素材U盘 (E:)' })).toBeInTheDocument();
    expect(
      within(networkGroup).getByRole('button', { name: 'media (\\\\nas) (Z:)' }),
    ).toBeInTheDocument();
    expect(within(virtualGroup).getByRole('button', { name: '虚拟磁盘 (R:)' })).toBeInTheDocument();

    fireEvent.click(within(networkGroup).getByRole('button', { name: 'media (\\\\nas) (Z:)' }));
    expect(onNavigate).toHaveBeenCalledWith('Z:\\');
  });
});
