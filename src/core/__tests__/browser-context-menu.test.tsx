import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { menu } from '@core/services/filePreferences';
import { BrowserContextMenu, type BrowserContextMenuRequest } from '@core/browser-workspace/components/BrowserContextMenu';
import { BrowserPane } from '@core/browser-workspace/components/BrowserPane';
import { BrowserSidebar } from '@core/browser-workspace/components/BrowserSidebar';
import { MillerColumnsView } from '@core/browser-workspace/components/MillerColumnsView';
import { createDefaultTab } from '@core/browser-workspace/logic/store';
import type { FileBrowserItem } from '@core/file-browser';
import {
  IPC_COMMANDS,
  type ShellBuildMenuResponse,
  type ShellMenuItem,
} from '@shared/protocol';

function makeFile(name: string, path: string, isDir = false): FileBrowserItem {
  return {
    id: path,
    name,
    path,
    isDir,
    size: isDir ? 0 : 1024,
    mtimeMs: 1700000000000,
    ext: isDir ? '' : name.split('.').pop() ?? '',
    category: isDir ? 'folder' : 'image',
    hidden: false,
  };
}

function makeShellItem(overrides: Partial<ShellMenuItem>): ShellMenuItem {
  return {
    id: 1,
    label: 'Native Action',
    hint: null,
    mnemonic: null,
    verb: '',
    iconDataUrl: null,
    iconMonochrome: false,
    enabled: true,
    checked: false,
    separator: false,
    children: [],
    deferred: null,
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeRequest(overrides?: Partial<BrowserContextMenuRequest>): BrowserContextMenuRequest {
  const file = makeFile('poster.png', 'D:\\Assets\\poster.png', false);
  return {
    x: 120,
    y: 120,
    screenX: 220,
    screenY: 260,
    targetKind: 'items',
    items: [file],
    currentPath: 'D:\\Assets',
    ...overrides,
  };
}

describe('BrowserContextMenu (app panel + seamless native shell menu)', () => {
  let kernel: FrontendKernel | null = null;

  afterEach(() => {
    cleanup();
    kernel?.dispose();
    kernel = null;
  });

  it('opens app panel immediately, loads native menu in background, and seamlessly populates on hover', async () => {
    kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const deferredBuild = createDeferred<ShellBuildMenuResponse>();
    const releaseCalls: number[] = [];
    const fillCalls: number[] = [];

    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_BUILD_MENU, () => deferredBuild.promise);
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_FILL_DEFERRED, (req) => {
      fillCalls.push(req.sessionId);
      return {
        submenus: [
          {
            deferredId: 0,
            items: [makeShellItem({ id: 50, label: '发送到桌面快捷方式', verb: 'sendto.desktop' })],
          },
        ],
      };
    });
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_RELEASE_MENU, (req) => {
      releaseCalls.push(req.sessionId);
      return { released: true };
    });
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_LIST_OPEN_WITH, () => ({
      supported: true,
      ext: '.png',
      apps: [
        {
          name: 'Photoshop',
          id: 'ps.exe',
          iconDataUrl: 'data:image/png;base64,AA==',
          iconMonochrome: false,
        },
      ],
    }));

    const onClose = vi.fn();
    render(
      <BrowserContextMenu
        kernel={kernel}
        request={makeRequest()}
        isDualMode={true}
        clipboard={{ mode: 'copy', paths: ['D:\\Other\\a.png'] }}
        onClose={onClose}
        onRefresh={vi.fn()}
        onNavigate={vi.fn()}
        onAddTab={vi.fn()}
        onOpenItem={vi.fn()}
        onQuickLook={vi.fn()}
        onRenameStart={vi.fn()}
        onCopyItems={vi.fn()}
        onCutItems={vi.fn()}
        onPaste={vi.fn()}
        onCreateFolder={vi.fn()}
        onDeleteItems={vi.fn()}
        onRevealPath={vi.fn()}
        onTransferToOpposite={vi.fn()}
      />,
    );

    // App panel appears immediately even before native shell menu resolves
    expect(screen.getByTestId('browser-context-menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /默认程序打开/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '复制创建分支' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /快速预览/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /复制到对侧栏/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '剪切' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '复制' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '属性' })).toBeInTheDocument();

    // Hover "更多选项" while still loading -> seamlessly shows loading panel
    const moreBtn = screen.getByTestId('context-menu-more-options');
    fireEvent.mouseEnter(moreBtn.parentElement!);
    expect(screen.getByTestId('shell-native-submenu')).toBeInTheDocument();
    expect(screen.getByText('正在加载系统原生菜单…')).toBeInTheDocument();

    // Resolve background native build -> items appear seamlessly in the already-open panel
    await act(async () => {
      deferredBuild.resolve({
        supported: true,
        sessionId: 42,
        items: [
          makeShellItem({
            id: 0,
            label: '7-Zip',
            iconDataUrl: 'data:image/png;base64,AA==',
            iconMonochrome: true,
            children: [makeShellItem({ id: 12, label: '添加到压缩文件...', hint: '7z' })],
          }),
          makeShellItem({ id: 13, label: '始终保留在此设备上', checked: true }),
          makeShellItem({ id: 0, label: '发送到', deferred: 0 }),
        ],
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('menuitem', { name: /7-Zip/ })).toBeInTheDocument();
    });
    expect(screen.getByRole('menuitem', { name: /始终保留在此设备上/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText('正在加载系统原生菜单…')).not.toBeInTheDocument();
    expect(fillCalls).toEqual([42]);

    // Hover nested 7-Zip submenu -> cascading submenu opens
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: /7-Zip/ }).parentElement!);
    const nativeExtension = await screen.findByRole('menuitem', { name: /添加到压缩文件/ });
    expect(nativeExtension).toBeInTheDocument();
    expect(nativeExtension.querySelector('.fl-cm-icon-slot svg, .fl-cm-icon-slot img, .fl-cm-icon-mask')).not.toBeNull();

    // Hover deferred "发送到" submenu -> already patched from background fill
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: /发送到/ }).parentElement!);
    expect(await screen.findByRole('menuitem', { name: /发送到桌面快捷方式/ })).toBeInTheDocument();

    // Escape closes submenu first, then closes root menu and releases session 42
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('shell-native-submenu')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    cleanup();
    expect(releaseCalls).toEqual([42]);
  });

  it('invokes native shell item without releasing session and handles rename / refresh / openWith / verb', async () => {
    kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const invokeCalls: Array<{ sessionId: number; itemId: number }> = [];
    const releaseCalls: number[] = [];
    const openWithCalls: Array<{ ext: string; handlerId: string }> = [];
    const verbCalls: string[] = [];

    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_BUILD_MENU, () => ({
      supported: true,
      sessionId: 99,
      items: [makeShellItem({ id: 7, label: '用 Notepad++ 编辑', verb: 'npp' })],
    }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_INVOKE_MENU, (req) => {
      invokeCalls.push({ sessionId: req.sessionId, itemId: req.itemId });
      return { outcome: 'invoked' as const, verb: 'npp' };
    });
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_RELEASE_MENU, (req) => {
      releaseCalls.push(req.sessionId);
      return { released: true };
    });
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_LIST_OPEN_WITH, () => ({
      supported: true,
      ext: '.png',
      apps: [{ name: '画图', id: 'mspaint.exe', iconDataUrl: null, iconMonochrome: false }],
    }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_INVOKE_OPEN_WITH, (req) => {
      openWithCalls.push({ ext: req.ext, handlerId: req.handlerId });
      return { invoked: true };
    });
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_INVOKE_VERB, (req) => {
      verbCalls.push(req.verb);
      return { invoked: true };
    });

    const onClose = vi.fn();
    const onRefresh = vi.fn();
    const { rerender } = render(
      <BrowserContextMenu
        kernel={kernel}
        request={makeRequest()}
        isDualMode={false}
        clipboard={null}
        onClose={onClose}
        onRefresh={onRefresh}
        onNavigate={vi.fn()}
        onAddTab={vi.fn()}
        onOpenItem={vi.fn()}
        onQuickLook={vi.fn()}
        onRenameStart={vi.fn()}
        onCopyItems={vi.fn()}
        onCutItems={vi.fn()}
        onPaste={vi.fn()}
        onCreateFolder={vi.fn()}
        onDeleteItems={vi.fn()}
        onRevealPath={vi.fn()}
      />,
    );

    // Wait for background build to finish before hovering "更多选项"
    await waitFor(() => {
      expect(screen.getByTestId('context-menu-more-options').querySelector('.fl-cm-ready-dot')).toBeInTheDocument();
    });

    // Hover opens already-ready native panel instantly
    fireEvent.mouseEnter(screen.getByTestId('context-menu-more-options').parentElement!);
    const nppItem = screen.getByRole('menuitem', { name: /用 Notepad\+\+ 编辑/ });
    fireEvent.click(nppItem);

    await waitFor(() => {
      expect(invokeCalls).toEqual([{ sessionId: 99, itemId: 7 }]);
      expect(onRefresh).toHaveBeenCalledTimes(1);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(releaseCalls).toEqual([]);

    // Re-open to verify Open With and Properties verb
    rerender(
      <BrowserContextMenu
        kernel={kernel}
        request={makeRequest({ x: 140 })}
        isDualMode={false}
        clipboard={null}
        onClose={onClose}
        onRefresh={onRefresh}
        onNavigate={vi.fn()}
        onAddTab={vi.fn()}
        onOpenItem={vi.fn()}
        onQuickLook={vi.fn()}
        onRenameStart={vi.fn()}
        onCopyItems={vi.fn()}
        onCutItems={vi.fn()}
        onPaste={vi.fn()}
        onCreateFolder={vi.fn()}
        onDeleteItems={vi.fn()}
        onRevealPath={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: /打开方式/ }).parentElement!);
    fireEvent.click(await screen.findByRole('menuitem', { name: /画图/ }));
    await waitFor(() => {
      expect(openWithCalls).toEqual([{ ext: '.png', handlerId: 'mspaint.exe' }]);
    });

    rerender(
      <BrowserContextMenu
        kernel={kernel}
        request={makeRequest({ x: 160 })}
        isDualMode={false}
        clipboard={null}
        onClose={onClose}
        onRefresh={onRefresh}
        onNavigate={vi.fn()}
        onAddTab={vi.fn()}
        onOpenItem={vi.fn()}
        onQuickLook={vi.fn()}
        onRenameStart={vi.fn()}
        onCopyItems={vi.fn()}
        onCutItems={vi.fn()}
        onPaste={vi.fn()}
        onCreateFolder={vi.fn()}
        onDeleteItems={vi.fn()}
        onRevealPath={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '属性' }));
    await waitFor(() => {
      expect(verbCalls).toEqual(['properties']);
    });
  });

  it('supports Shift+right-click classic native menu and multi-select paths in BrowserPane', async () => {
    kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    const classicCalls: Array<{ targetKind: string; paths: string[]; extended?: boolean }> = [];
    const buildCalls: Array<{ targetKind: string; paths: string[] }> = [];

    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, () => ({
      parentPath: 'D:\\Assets',
      entries: [
        {
          id: '1',
          name: 'a.png',
          path: 'D:\\Assets\\a.png',
          kind: 'image' as const,
          size: 10,
          mtimeMs: 1700000000000,
          mimeType: 'image/png',
        },
        {
          id: '2',
          name: 'b.png',
          path: 'D:\\Assets\\b.png',
          kind: 'image' as const,
          size: 20,
          mtimeMs: 1700000000000,
          mimeType: 'image/png',
        },
      ],
      totalCount: 2,
      directFolderCount: 0,
      directFileCount: 2,
      totalRecursiveCount: 2,
    }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_BUILD_MENU, (req) => {
      buildCalls.push({ targetKind: req.targetKind, paths: req.paths });
      return { supported: true, sessionId: 5, items: [] };
    });
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_SHOW_NATIVE_MENU, (req) => {
      classicCalls.push({ targetKind: req.targetKind, paths: req.paths, extended: req.extended });
      return { supported: true, outcome: 'dismissed' as const };
    });

    const tab = createDefaultTab('D:\\Assets');
    render(
      <BrowserPane
        kernel={kernel}
        paneId="left"
        paneState={{ tabs: [tab], activeTabId: tab.id }}
        isActive={true}
        isDualMode={false}
        showHidden={false}
        clipboard={null}
        refreshTick={0}
        selectedIds={new Set(['D:\\Assets\\a.png', 'D:\\Assets\\b.png'])}
        renamingItemId={null}
        onActivate={vi.fn()}
        onSwitchTab={vi.fn()}
        onAddTab={vi.fn()}
        onCloseTab={vi.fn()}
        onNavigate={vi.fn()}
        onGoBack={vi.fn()}
        onGoForward={vi.fn()}
        onGoHistoryIndex={vi.fn()}
        onRefresh={vi.fn()}
        onUpdateTab={vi.fn()}
        onSelectionChange={vi.fn()}
        onRenamingChange={vi.fn()}
        onRenameItem={vi.fn(async () => {})}
        onDeleteItems={vi.fn()}
        onCopyItems={vi.fn()}
        onCutItems={vi.fn()}
        onPaste={vi.fn()}
        onDropPaths={vi.fn()}
        onCreateFolder={vi.fn()}
        onQuickLook={vi.fn()}
        onOpenItem={vi.fn()}
        onRevealPath={vi.fn()}
      />,
    );

    const rowA = await screen.findByText('a.png');

    // Right-clicking a selected item preserves multi-selection for both app & native menus
    fireEvent.contextMenu(rowA, { clientX: 80, clientY: 90 });
    expect(screen.getByText('已选中 2 项')).toBeInTheDocument();
    await waitFor(() => {
      expect(buildCalls).toEqual([
        { targetKind: 'items', paths: ['D:\\Assets\\a.png', 'D:\\Assets\\b.png'] },
      ]);
    });

    // Shift+right-click invokes classic Win32 menu directly
    fireEvent.contextMenu(rowA, { clientX: 80, clientY: 90, shiftKey: true });
    await waitFor(() => {
      expect(classicCalls).toEqual([
        {
          targetKind: 'items',
          paths: ['D:\\Assets\\a.png', 'D:\\Assets\\b.png'],
          extended: true,
        },
      ]);
    });
  });

  it('enables Paste from Windows system clipboard, supports single-item permanent delete, and portals submenus to document.body', async () => {
    kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_CLIPBOARD_HAS_FILES, () => ({
      supported: true,
      hasFiles: true,
      sequence: 7,
    }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_BUILD_MENU, () => ({
      supported: true,
      sessionId: 11,
      items: [makeShellItem({ id: 3, label: '发送到压缩包', verb: 'zip' })],
    }));

    const onDeleteItems = vi.fn();
    const onPaste = vi.fn();

    render(
      <BrowserContextMenu
        kernel={kernel}
        request={makeRequest()}
        isDualMode={false}
        clipboard={null}
        onClose={vi.fn()}
        onRefresh={vi.fn()}
        onNavigate={vi.fn()}
        onOpenItem={vi.fn()}
        onQuickLook={vi.fn()}
        onRenameStart={vi.fn()}
        onCopyItems={vi.fn()}
        onCutItems={vi.fn()}
        onPaste={onPaste}
        onCreateFolder={vi.fn()}
        onDeleteItems={onDeleteItems}
        onRevealPath={vi.fn()}
      />,
    );

    // Paste becomes enabled because Windows system clipboard reports hasFiles: true
    const pasteBtn = screen.getByRole('button', { name: '粘贴' });
    await waitFor(() => {
      expect(pasteBtn).not.toBeDisabled();
    });

    // Single item now exposes permanent delete (Shift+Del)
    const permDelete = screen.getByRole('menuitem', { name: /永久删除/ });
    fireEvent.click(permDelete);
    expect(onDeleteItems).toHaveBeenCalledWith([expect.objectContaining({ name: 'poster.png' })], true);

    // Hover "更多选项" -> submenu is portaled directly onto document.body (outside root backdrop-filter)
    fireEvent.mouseEnter(screen.getByTestId('context-menu-more-options').parentElement!);
    const submenu = await screen.findByTestId('shell-native-submenu');
    expect(submenu.parentElement).toBe(document.body);
  });

  it('opens background context menu on empty folder state and handles Ctrl+Shift+C / Alt+Enter without triggering Ctrl+C copy', async () => {
    kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, () => ({
      parentPath: 'D:\\Empty',
      entries: [],
      totalCount: 0,
      directFolderCount: 0,
      directFileCount: 0,
      totalRecursiveCount: 0,
    }));

    const onCopyItems = vi.fn();
    const onCopyPaths = vi.fn();
    const onShowProperties = vi.fn();
    const tab = createDefaultTab('D:\\Empty');

    render(
      <BrowserPane
        kernel={kernel}
        paneId="left"
        paneState={{ tabs: [tab], activeTabId: tab.id }}
        isActive={true}
        isDualMode={false}
        showHidden={false}
        clipboard={null}
        refreshTick={0}
        selectedIds={new Set()}
        renamingItemId={null}
        onActivate={vi.fn()}
        onSwitchTab={vi.fn()}
        onAddTab={vi.fn()}
        onCloseTab={vi.fn()}
        onNavigate={vi.fn()}
        onGoBack={vi.fn()}
        onGoForward={vi.fn()}
        onGoHistoryIndex={vi.fn()}
        onRefresh={vi.fn()}
        onUpdateTab={vi.fn()}
        onSelectionChange={vi.fn()}
        onRenamingChange={vi.fn()}
        onRenameItem={vi.fn(async () => {})}
        onDeleteItems={vi.fn()}
        onCopyItems={onCopyItems}
        onCutItems={vi.fn()}
        onPaste={vi.fn()}
        onDropPaths={vi.fn()}
        onCreateFolder={vi.fn()}
        onQuickLook={vi.fn()}
        onOpenItem={vi.fn()}
        onRevealPath={vi.fn()}
        onCopyPaths={onCopyPaths}
        onShowProperties={onShowProperties}
      />,
    );

    const emptyLabel = await screen.findByText('此文件夹为空');
    menu.reveal.change(false);
    try {
      fireEvent.contextMenu(emptyLabel, { clientX: 100, clientY: 100 });
      expect(screen.queryByRole('menuitem', { name: '在资源管理器中打开' })).toBeNull();
    } finally {
      menu.reveal.reset();
    }
    expect(screen.getByTestId('browser-context-menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /新建文件夹/ })).toBeInTheDocument();

    // Verify Ctrl+Shift+C triggers copy paths (not copy items) and Alt+Enter triggers properties
    const pane = screen.getByTestId('bw-pane-left');
    const fbRoot = pane.querySelector('.fl-fb-root')!;
    fireEvent.keyDown(fbRoot, { key: 'C', ctrlKey: true, shiftKey: true });
    expect(onCopyItems).not.toHaveBeenCalled();
    expect(onCopyPaths).toHaveBeenCalledWith([], false, 'D:\\Empty');

    fireEvent.keyDown(fbRoot, { key: 'Enter', altKey: true });
    expect(onShowProperties).toHaveBeenCalledWith([], 'D:\\Empty');
  });

  it('supports inline rename in MillerColumnsView and right-click context menu on BrowserSidebar', async () => {
    kernel = new FrontendKernel();
    await kernel.boot({ loadConfig: false });

    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, () => ({
      parentPath: 'D:\\',
      entries: [
        {
          id: '1',
          name: 'notes.txt',
          path: 'D:\\notes.txt',
          kind: 'file' as const,
          size: 42,
          mtimeMs: 1700000000000,
          mimeType: 'text/plain',
        },
      ],
      totalCount: 1,
      directFolderCount: 0,
      directFileCount: 1,
      totalRecursiveCount: 1,
    }));
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_DRIVES, () => ({
      drives: [{ name: 'D:', path: 'D:\\', label: 'Data (D:)', kind: 'local' as const, removable: false }],
    }));

    const onRenameItem = vi.fn(async () => {});
    const onRenamingChange = vi.fn();

    render(
      <MillerColumnsView
        kernel={kernel}
        currentPath={'D:\\'}
        history={{ entries: ['D:\\'], index: 0 }}
        showHidden={false}
        refreshTick={0}
        selectedPath={'D:\\notes.txt'}
        renamingItemId={'D:\\notes.txt'}
        onRenamingChange={onRenamingChange}
        onRenameItem={onRenameItem}
        onNavigate={vi.fn()}
        onGoBack={vi.fn()}
        onGoForward={vi.fn()}
        onGoHistoryIndex={vi.fn()}
        onRefresh={vi.fn()}
        onSelectItem={vi.fn()}
        onOpenItem={vi.fn()}
        onQuickLook={vi.fn()}
        onCreateFolder={vi.fn()}
      />,
    );

    const renameInput = await screen.findByRole('textbox', { name: '重命名' });
    fireEvent.change(renameInput, { target: { value: 'readme.txt' } });
    fireEvent.keyDown(renameInput, { key: 'Enter' });
    await waitFor(() => {
      expect(onRenameItem).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'D:\\notes.txt' }),
        'readme.txt',
      );
    });

    // Sidebar drive right-click fires onPathContextMenu
    const onPathContextMenu = vi.fn();
    render(
      <BrowserSidebar
        bridge={kernel.bridge}
        activePath={'D:\\'}
        favorites={[]}
        recents={[]}
        projects={[]}
        onNavigate={vi.fn()}
        onOpenInNewTab={vi.fn()}
        onRemoveFavorite={vi.fn()}
        onPathContextMenu={onPathContextMenu}
      />,
    );

    const driveBtn = await screen.findByText('Data (D:)');
    fireEvent.contextMenu(driveBtn);
    expect(onPathContextMenu).toHaveBeenCalledWith('D:\\', 'Data (D:)', expect.anything());
  });
});
