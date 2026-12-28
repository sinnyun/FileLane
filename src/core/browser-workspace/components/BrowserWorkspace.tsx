import {openClassicNativeMenu,toPhysicalScreenPos} from './nativeMenu';
import { FileTools } from '../../file-tools/FileTools';
import { syncDisk } from '../../file-tools/sync';
import { useTransfer } from '../../file-tools/useTransfer';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import FolderKanbanIcon from 'kubai-icons-react/line/icons/folder-kanban';
import FolderPlusIcon from 'kubai-icons-react/line/icons/folder-plus';
import PanelRightCloseIcon from 'kubai-icons-react/line/icons/panel-right-close';
import PanelRightIcon from 'kubai-icons-react/line/icons/panel-right';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  defaultNormalizePath,
  type FileBrowserClipboardState,
  type FileBrowserItem,
} from '../../file-browser';
import type { FrontendKernel } from '../../kernel/kernel';
import { getParentPath, loadProjects, type ProjectRecord } from '../../shell/projectStore';
import {
  addFavorite,
  addTabToPane,
  closeTabInPane,
  createFavoriteGroup,
  deleteFavoriteGroup,
  getActiveTab,
  goBackPaneTab,
  goForwardPaneTab,
  goHistoryIndexPaneTab,
  loadBrowserWorkspaceState,
  moveFavorite,
  moveFavoriteGroup,
  moveFavoriteToGroup,
  navigatePaneTab,
  renameFavorite,
  renameFavoriteGroup,
  saveBrowserWorkspaceState,
  swapPanes,
  switchTabInPane,
  syncOppositePane,
  toggleFavorite,
  toggleFavoriteGroupCollapsed,
  updateActiveTab,
} from '../logic/store';
import {
  BrowserContextMenu,
  type BrowserContextMenuRequest,
} from './BrowserContextMenu';
import { BrowserPane } from './BrowserPane';
import { BrowserPreviewPanel } from './BrowserPreviewPanel';
import { BrowserSidebar } from './BrowserSidebar';
import { FavoriteManagerModal } from './FavoriteManagerModal';
import { MillerColumnsView } from './MillerColumnsView';
import type { BrowserLayoutMode, BrowserWorkspaceState, PaneId } from '../types';
import '../browser-workspace.css';

export interface BrowserWorkspaceProps {
  kernel: FrontendKernel;
  externalPathRequest?: { path: string; nonce: number } | null;
  onPromoteToProject?: (path: string) => void;
}

const EMPTY_SUMMARY = { folders: 0, files: 0, totalBytes: 0 };

export function BrowserWorkspace({
  kernel,
  externalPathRequest,
  onPromoteToProject,
}: BrowserWorkspaceProps) {
  const [ws, setWs] = useState<BrowserWorkspaceState>(() => loadBrowserWorkspaceState());
  const [clipboard, setClipboard] = useState<FileBrowserClipboardState | null>(null);
  const [systemClipboardHasFiles, setSystemClipboardHasFiles] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [projects, setProjects] = useState<ProjectRecord[]>(() => loadProjects());

  // Per-pane selection tracking
  const [selections, setSelections] = useState<{
    left: { ids: Set<string>; items: FileBrowserItem[]; summary: typeof EMPTY_SUMMARY };
    right: { ids: Set<string>; items: FileBrowserItem[]; summary: typeof EMPTY_SUMMARY };
  }>({
    left: { ids: new Set(), items: [], summary: EMPTY_SUMMARY },
    right: { ids: new Set(), items: [], summary: EMPTY_SUMMARY },
  });
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [pendingSelectPath, setPendingSelectPath] = useState<{
    path: string;
    rename?: boolean;
  } | null>(null);
  const [sidebarMenu, setSidebarMenu] = useState<BrowserContextMenuRequest | null>(null);
  const [newFolderModal, setNewFolderModal] = useState<{ parentPath: string; name: string } | null>(
    null,
  );
  const [favoriteManagerOpen, setFavoriteManagerOpen] = useState(false);

  const centerRef = useRef<HTMLDivElement | null>(null);
  const draggingSplitRef = useRef(false);
  const lastExtNonceRef = useRef<number | null>(null);

  const layoutButtons: Array<{ mode: BrowserLayoutMode; label: string }> = useMemo(
    () => [
      { mode: 'single', label: '单栏' },
      { mode: 'dual', label: '双栏' },
      { mode: 'columns', label: '分栏列' },
    ],
    [],
  );

  const { layoutMode, showHidden, sidebarOpen, previewOpen } = ws;
  useEffect(
    () =>
      kernel.ui.registerSettings({
        id: 'browser',
        title: '文件浏览',
        order: 20,
        fields: [
          {
            type: 'select',
            label: '浏览布局',
            value: layoutMode,
            options: layoutButtons.map(({ mode, label }) => ({ id: mode, label })),
            change: (value) =>
              setWs((prev) => ({
                ...prev,
                layoutMode: layoutButtons.find((b) => b.mode === value)?.mode ?? prev.layoutMode,
              })),
          },
          {
            type: 'toggle',
            label: '显示隐藏文件',
            value: showHidden,
            change: (value) => setWs((prev) => ({ ...prev, showHidden: value })),
          },
          {
            type: 'toggle',
            label: '显示导航栏',
            value: sidebarOpen,
            change: (value) => setWs((prev) => ({ ...prev, sidebarOpen: value })),
          },
          {
            type: 'toggle',
            label: '显示预览面板',
            value: previewOpen,
            change: (value) => setWs((prev) => ({ ...prev, previewOpen: value })),
          },
        ],
      }),
    [kernel, layoutButtons, layoutMode, showHidden, sidebarOpen, previewOpen],
  );

  // Persist workspace state to localStorage
  useEffect(() => {
    saveBrowserWorkspaceState(ws);
  }, [ws]);

  // Sync Windows system clipboard availability on mount and window focus (for Explorer -> FileLane paste)
  useEffect(() => {
    let alive = true;
    const syncClipboard = () => {
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_CLIPBOARD_HAS_FILES, {})
        .then((res) => {
          if (alive) setSystemClipboardHasFiles(Boolean(res.supported && res.hasFiles));
        })
        .catch(() => {
          if (alive) setSystemClipboardHasFiles(false);
        });
    };
    syncClipboard();
    window.addEventListener('focus', syncClipboard);
    return () => {
      alive = false;
      window.removeEventListener('focus', syncClipboard);
    };
  }, [kernel.bridge]);

  // Bootstrap first drive if panes are empty
  useEffect(() => {
    const leftEmpty = !getActiveTab(ws.panes.left).path;
    const rightEmpty = !getActiveTab(ws.panes.right).path;
    if (!leftEmpty && !rightEmpty) return;

    let alive = true;
    void kernel.bridge
      .invoke(IPC_COMMANDS.FS_LIST_DRIVES, {})
      .then((res) => {
        if (!alive) return;
        const first = res.drives[0]?.path;
        if (!first) return;
        setWs((prev) => {
          let next = prev;
          if (!getActiveTab(next.panes.left).path) {
            next = navigatePaneTab(next, 'left', first);
          }
          if (!getActiveTab(next.panes.right).path) {
            next = navigatePaneTab(next, 'right', first);
          }
          return next;
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [kernel.bridge, ws.panes.left, ws.panes.right]);

  // Handle external navigation requests (e.g., "Browse Project Root" from AppShell)
  useEffect(() => {
    if (!externalPathRequest || !externalPathRequest.path) return;
    if (lastExtNonceRef.current === externalPathRequest.nonce) return;
    lastExtNonceRef.current = externalPathRequest.nonce;
    setWs((prev) => navigatePaneTab(prev, prev.activePane, externalPathRequest.path));
    setProjects(loadProjects());
  }, [externalPathRequest]);

  // Resizable splitter pointer handlers
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!draggingSplitRef.current || !centerRef.current) return;
      const rect = centerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0.2, Math.min(0.8, (e.clientX - rect.left) / rect.width));
      setWs((prev) => ({ ...prev, splitRatio: ratio }));
    };
    const onUp = () => {
      draggingSplitRef.current = false;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  const activePaneId = ws.activePane;
  const oppositePaneId: PaneId = activePaneId === 'left' ? 'right' : 'left';
  const activeTab = getActiveTab(ws.panes[activePaneId]);
  const oppositeTab = getActiveTab(ws.panes[oppositePaneId]);
  const activeSelection = selections[activePaneId];
  const activePath = activeTab.path;

  const bumpRefresh = useCallback(() => setRefreshTick((t) => t + 1), []);

  const handleAddFavoriteToGroup = useCallback((path: string, groupId: string | null) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    const key = defaultNormalizePath(trimmed);
    setWs((prev) => {
      const exists = prev.favorites.some((f) => defaultNormalizePath(f.path) === key);
      return {
        ...prev,
        favorites: exists
          ? moveFavoriteToGroup(prev.favorites, trimmed, groupId)
          : addFavorite(prev.favorites, trimmed, undefined, groupId),
      };
    });
  }, []);

  const handleQuickLook = useCallback(
    (item: FileBrowserItem) => {
      const previewItem: CanvasItem = {
        id: item.id,
        kind: item.isDir ? 'folder' : item.category === 'image' ? 'image' : item.category === 'archive' ? 'archive' : 'file',
        title: item.name,
        sourcePath: item.path,
        archiveSource: null,
        mimeType: null,
        position: { x: 0, y: 0 },
        size: { width: 400, height: 300 },
        rotation: 0,
        zIndex: 0,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'original',
        metadata: {
          size: item.size,
          mtimeMs: item.mtimeMs,
        },
      };
      void kernel.bridge.invoke(IPC_COMMANDS.HOST_OPEN_QUICKLOOK, { item: previewItem });
    },
    [kernel.bridge],
  );

  const handleOpenItem = useCallback(
    (item: FileBrowserItem) => {
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_OPEN_ENTRY, { path: item.path })
        .catch((err) => {
          kernel.ui.pushToast(err instanceof Error ? err.message : '打开文件失败', 'error');
        });
    },
    [kernel.bridge, kernel.ui],
  );

  const handleRevealPath = useCallback(
    (path: string) => {
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_REVEAL_ENTRY, { path })
        .catch((err) => {
          kernel.ui.pushToast(err instanceof Error ? err.message : '定位失败', 'error');
        });
    },
    [kernel.bridge, kernel.ui],
  );

  const handleRenameItem = useCallback(
    async (item: FileBrowserItem, newName: string) => {
      try {
        const renamed=await kernel.bridge.invoke(IPC_COMMANDS.FS_RENAME_ENTRY, {
          sourcePath: item.path,
          newName,
        });
        if(renamed?.newPath)syncDisk(kernel.state,[{from:item.path,to:renamed.newPath}]);
        kernel.ui.pushToast(`已重命名为「${newName}」`, 'success', 1400);
        bumpRefresh();
      } catch (err) {
        kernel.ui.pushToast(err instanceof Error ? err.message : '重命名失败', 'error');
      }
    },
    [kernel.bridge, kernel.ui, kernel.state, bumpRefresh],
  );

  const handleDeleteItems = useCallback(
    (items: readonly FileBrowserItem[], permanent = false) => {
      if (items.length === 0) return;
      if (permanent && !window.confirm(`确定要永久删除选中的 ${items.length} 项吗？此操作无法撤销。`)) {
        return;
      }
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_DELETE_ENTRY, {
          paths: items.map((it) => it.path),
          permanent,
        })
        .then(() => {
          syncDisk(kernel.state,items.map(it=>({from:it.path,to:''})));
          kernel.ui.pushToast(
            permanent ? `已永久删除 ${items.length} 项` : `已将 ${items.length} 项移至回收站`,
            'success',
            1600,
          );
          setSelections((prev) => ({
            ...prev,
            [activePaneId]: { ids: new Set(), items: [], summary: prev[activePaneId].summary },
          }));
          bumpRefresh();
        })
        .catch((err) => {
          kernel.ui.pushToast(err instanceof Error ? err.message : '删除失败', 'error');
        });
    },
    [kernel.bridge, kernel.ui, kernel.state, activePaneId, bumpRefresh],
  );

  const handleCopyItems = useCallback(
    (items: readonly FileBrowserItem[]) => {
      if (items.length === 0) return;
      const paths = items.map((it) => it.path);
      setClipboard({ mode: 'copy', paths });
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_CLIPBOARD_SET, { paths, mode: 'copy' })
        .then((res) => {
          if (res.supported && res.ok) setSystemClipboardHasFiles(true);
        })
        .catch(() => {});
      kernel.ui.pushToast(`已复制 ${items.length} 项`, 'info', 1200);
    },
    [kernel.bridge, kernel.ui],
  );

  const handleCutItems = useCallback(
    (items: readonly FileBrowserItem[]) => {
      if (items.length === 0) return;
      const paths = items.map((it) => it.path);
      setClipboard({ mode: 'cut', paths });
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_CLIPBOARD_SET, { paths, mode: 'cut' })
        .then((res) => {
          if (res.supported && res.ok) setSystemClipboardHasFiles(true);
        })
        .catch(() => {});
      kernel.ui.pushToast(`已剪切 ${items.length} 项`, 'info', 1200);
    },
    [kernel.bridge, kernel.ui],
  );

  const handleCopyPaths = useCallback(
    (items: readonly FileBrowserItem[], quoted: boolean, fallbackPath?: string) => {
      const paths =
        items.length > 0
          ? items.map((it) => it.path)
          : fallbackPath
            ? [fallbackPath]
            : [];
      if (paths.length === 0) return;
      const text = paths.map((p) => (quoted ? `"${p}"` : p)).join('\n');
      if (!navigator.clipboard?.writeText) {
        kernel.ui.pushToast(`路径：${text}`, 'info', 2200);
        return;
      }
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          kernel.ui.pushToast(quoted ? '已带引号复制路径' : '已复制路径', 'info', 1200);
        })
        .catch(() => {
          kernel.ui.pushToast('剪贴板不可用，无法复制路径', 'warning', 2000);
        });
    },
    [kernel.ui],
  );

  const handleShowProperties = useCallback(
    (items: readonly FileBrowserItem[], currentDir: string) => {
      const targetKind = items.length > 0 ? 'items' : 'background';
      const paths = items.map((it) => it.path);
      if (targetKind === 'background' && !currentDir) return;
      void kernel.bridge
        .invoke(IPC_COMMANDS.SHELL_INVOKE_VERB, {
          targetKind,
          paths,
          dir: currentDir || null,
          verb: 'properties',
        })
        .catch((err) => {
          kernel.ui.pushToast(err instanceof Error ? err.message : '打开属性失败', 'error');
        });
    },
    [kernel.bridge, kernel.ui],
  );

  const handleOpenLocation = useCallback(
    (targetPath: string) => {
      const parent = getParentPath(targetPath);
      if (parent) {
        setPendingSelectPath({ path: targetPath, rename: false });
        setWs((prev) => navigatePaneTab(prev, prev.activePane, parent));
        return;
      }
      handleRevealPath(targetPath);
    },
    [handleRevealPath],
  );

  const handleNewFileCreated = useCallback(
    (filePath: string) => {
      setPendingSelectPath({ path: filePath, rename: true });
      bumpRefresh();
    },
    [bumpRefresh],
  );

  const handleSidebarContextMenu = useCallback(
    (path: string, label: string, event: MouseEvent<HTMLElement>) => {
      const item: FileBrowserItem = {
        id: path,
        name: label,
        path,
        isDir: true,
        size: 0,
        mtimeMs: 0,
        ext: '',
        category: 'folder',
        hidden: false,
      };
      const { screenX, screenY } = toPhysicalScreenPos(event);
      const nextRequest: BrowserContextMenuRequest = {
        x: event.clientX,
        y: event.clientY,
        screenX,
        screenY,
        targetKind: 'one',
        items: [item],
        currentPath: path,
      };

      if (event.shiftKey) {
        setSidebarMenu(null);
        void openClassicNativeMenu(
          kernel,
          {
            targetKind: 'one',
            paths: [path],
            dir: path,
            screenX,
            screenY,
            extended: true,
          },
          {
            onOpenLocation: handleOpenLocation,
            onRefresh: bumpRefresh,
            onCreateFolder: () => setNewFolderModal({ parentPath: path, name: '新建文件夹' }),
            onNewFileCreated: handleNewFileCreated,
          },
        ).then((opened) => {
          if (!opened) {
            setSidebarMenu(nextRequest);
          }
        });
        return;
      }

      setSidebarMenu(nextRequest);
    },
    [kernel, handleOpenLocation, bumpRefresh, handleNewFileCreated],
  );

  const { startTransfer, transferPanel }=useTransfer(kernel,bumpRefresh,setClipboard,setSystemClipboardHasFiles);
  const handleTransferPaths = useCallback(
    async (
      sourcePaths: readonly string[],
      targetDir: string,
      mode: 'copy' | 'move',
      clearSystemClipboard = false,
    ) => {
      if (sourcePaths.length === 0 || !targetDir) return;
      if(kernel.bridge.isTauri?.() && /Win/i.test(navigator.platform)){
        await startTransfer(sourcePaths,targetDir,mode,clearSystemClipboard);
        return;
      }
      const command = mode === 'copy' ? IPC_COMMANDS.FS_COPY_ENTRY : IPC_COMMANDS.FS_MOVE_ENTRY;
      let ok = 0;
      let failMsg: string | null = null;
      for (const sourcePath of sourcePaths) {
        try {
          await kernel.bridge.invoke(command, { sourcePath, targetDir });
          ok += 1;
        } catch (err) {
          failMsg = err instanceof Error ? err.message : '操作失败';
        }
      }
      if (ok > 0) {
        kernel.ui.pushToast(
          `${mode === 'copy' ? '已复制' : '已移动'} ${ok} 项`,
          'success',
          1600,
        );
        if (mode === 'move') {
          setClipboard(null);
          if (clearSystemClipboard) {
            setSystemClipboardHasFiles(false);
            void kernel.bridge
              .invoke(IPC_COMMANDS.FS_CLIPBOARD_SET, { paths: [], mode: 'copy' })
              .catch(() => {});
          }
        }
        bumpRefresh();
      }
      if (failMsg) {
        kernel.ui.pushToast(failMsg, 'error');
      }
    },
    [kernel.bridge, kernel.ui, bumpRefresh,startTransfer],
  );

  const handlePaste = useCallback(
    (targetDir: string) => {
      if (!targetDir) return;
      void (async () => {
        try {
          const sys = await kernel.bridge.invoke(IPC_COMMANDS.FS_CLIPBOARD_GET, {});
          if (sys.supported && sys.paths.length > 0 && sys.mode) {
            await handleTransferPaths(
              sys.paths,
              targetDir,
              sys.mode === 'cut' ? 'move' : 'copy',
              sys.mode === 'cut',
            );
            return;
          }
        } catch {
          // Fall back to in-app clipboard state below.
        }
        if (!clipboard || clipboard.paths.length === 0) return;
        await handleTransferPaths(
          clipboard.paths,
          targetDir,
          clipboard.mode === 'cut' ? 'move' : 'copy',
        );
      })();
    },
    [kernel.bridge, clipboard, handleTransferPaths],
  );

  const handleTransferToOpposite = useCallback(
    (items: readonly FileBrowserItem[], mode: 'copy' | 'move') => {
      const targetDir = oppositeTab.path;
      if (!targetDir) {
        kernel.ui.pushToast('对侧栏尚未打开目录', 'warning');
        return;
      }
      void handleTransferPaths(
        items.map((it) => it.path),
        targetDir,
        mode,
      );
    },
    [oppositeTab.path, handleTransferPaths, kernel.ui],
  );

  const handleCreateFolderSubmit = async () => {
    if (!newFolderModal) return;
    const trimmed = newFolderModal.name.trim();
    const parentPath = newFolderModal.parentPath;
    setNewFolderModal(null);
    if (!trimmed) return;
    try {
      await kernel.bridge.invoke(IPC_COMMANDS.FS_CREATE_DIR, {
        parentPath,
        name: trimmed,
      });
      kernel.ui.pushToast(`已创建文件夹「${trimmed}」`, 'success', 1400);
      bumpRefresh();
    } catch (err) {
      kernel.ui.pushToast(err instanceof Error ? err.message : '创建文件夹失败', 'error');
    }
  };

  const handlePickDirectory = useCallback(() => {
    void kernel.bridge
      .invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, { title: '选择要浏览的文件夹' })
      .then((res) => {
        if (res.path) {
          setWs((prev) => navigatePaneTab(prev, prev.activePane, res.path!));
        }
      });
  }, [kernel.bridge]);

  const isDual = ws.layoutMode === 'dual';

  const renderPane = (paneId: PaneId) => {
    const opp: PaneId = paneId === 'left' ? 'right' : 'left';
    return (
      <BrowserPane
        kernel={kernel}
        paneId={paneId}
        paneState={ws.panes[paneId]}
        isActive={ws.activePane === paneId}
        isDualMode={isDual}
        showHidden={ws.showHidden}
        clipboard={clipboard}
        refreshTick={refreshTick}
        selectedIds={selections[paneId].ids}
        renamingItemId={ws.activePane === paneId ? renamingId : null}
        onActivate={() => setWs((prev) => (prev.activePane === paneId ? prev : { ...prev, activePane: paneId }))}
        onSwitchTab={(tabId) => setWs((prev) => switchTabInPane(prev, paneId, tabId))}
        onAddTab={(path) => setWs((prev) => addTabToPane(prev, paneId, path))}
        onCloseTab={(tabId) => setWs((prev) => closeTabInPane(prev, paneId, tabId))}
        onNavigate={(path) => setWs((prev) => navigatePaneTab(prev, paneId, path))}
        onGoBack={() => setWs((prev) => goBackPaneTab(prev, paneId))}
        onGoForward={() => setWs((prev) => goForwardPaneTab(prev, paneId))}
        onGoHistoryIndex={(idx) => setWs((prev) => goHistoryIndexPaneTab(prev, paneId, idx))}
        onRefresh={bumpRefresh}
        onUpdateTab={(updater) => setWs((prev) => updateActiveTab(prev, paneId, updater))}
        onSelectionChange={(ids, items, summary) =>
          setSelections((prev) => ({
            ...prev,
            [paneId]: { ids, items, summary },
          }))
        }
        onRenamingChange={setRenamingId}
        onRenameItem={handleRenameItem}
        onDeleteItems={handleDeleteItems}
        onCopyItems={handleCopyItems}
        onCutItems={handleCutItems}
        onPaste={handlePaste}
        onDropPaths={(sourcePaths, targetDir, mode) => {
          void handleTransferPaths(sourcePaths, targetDir, mode);
        }}
        onCreateFolder={(parentPath) => setNewFolderModal({ parentPath, name: '新建文件夹' })}
        onQuickLook={handleQuickLook}
        onOpenItem={handleOpenItem}
        onOpenInOpposite={(path) => setWs((prev) => navigatePaneTab(prev, opp, path))}
        onTransferToOpposite={handleTransferToOpposite}
        onPromoteToProject={onPromoteToProject}
        onRevealPath={handleRevealPath}
        onCopyPaths={handleCopyPaths}
        onShowProperties={handleShowProperties}
        onOpenLocation={handleOpenLocation}
        onNewFileCreated={handleNewFileCreated}
        pendingSelectPath={pendingSelectPath}
        onPendingSelectConsumed={() => setPendingSelectPath(null)}
      />
    );
  };

  return (
    <div
      className="fl-bw-shell"
      data-testid="browser-workspace"
      onKeyDown={(e) => {
        if (e.key === 'Tab' && isDual) {
          const target = e.target as HTMLElement | null;
          if (
            target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.tagName === 'SELECT' ||
              target.tagName === 'BUTTON')
          ) {
            return;
          }
          e.preventDefault();
          setWs((prev) => ({ ...prev, activePane: prev.activePane === 'left' ? 'right' : 'left' }));
        }
      }}
    >
      <header className="fl-bw-commandbar">
        <div className="fl-bw-cmd-group">
          <button
            type="button"
            className="fl-bw-btn"
            onClick={() => setWs((prev) => ({ ...prev, sidebarOpen: !prev.sidebarOpen }))}
            title={ws.sidebarOpen ? '收起导航栏' : '展开导航栏'}
            aria-label={ws.sidebarOpen ? '收起导航栏' : '展开导航栏'}
          >
            ☰
          </button>

          <div className="fl-bw-segmented" role="group" aria-label="浏览布局">
            {layoutButtons.map((b) => (
              <button
                key={b.mode}
                type="button"
                aria-pressed={ws.layoutMode === b.mode}
                onClick={() => setWs((prev) => ({ ...prev, layoutMode: b.mode }))}
              >
                {b.label}
              </button>
            ))}
          </div>

          <span className="fl-bw-sep" />

          <button
            type="button"
            className="fl-bw-btn"
            disabled={!activePath}
            onClick={() => setNewFolderModal({ parentPath: activePath, name: '新建文件夹' })}
            title="新建文件夹 (Ctrl+Shift+N)"
          >
            <FolderPlusIcon size={13} />
            新建文件夹
          </button>
          {transferPanel}
          <FileTools className="fl-bw-btn" bridge={kernel.bridge} state={kernel.state} refresh={bumpRefresh} paths={activeSelection.items.length?activeSelection.items.map(it=>it.path):activePath?[activePath]:[]} pair={isDual&&activePath&&oppositeTab.path?[activePath,oppositeTab.path]:undefined}/>
          <button
            type="button"
            className="fl-bw-btn"
            disabled={activeSelection.items.length === 0}
            onClick={() => handleCopyItems(activeSelection.items)}
          >
            复制
          </button>
          <button
            type="button"
            className="fl-bw-btn"
            disabled={activeSelection.items.length === 0}
            onClick={() => handleCutItems(activeSelection.items)}
          >
            剪切
          </button>
          <button
            type="button"
            className="fl-bw-btn"
            disabled={(!clipboard || clipboard.paths.length === 0) && !systemClipboardHasFiles || !activePath}
            onClick={() => handlePaste(activePath)}
          >
            粘贴
          </button>

          {isDual ? (
            <>
              <span className="fl-bw-sep" />
              <button
                type="button"
                className="fl-bw-btn"
                disabled={activeSelection.items.length === 0 || !oppositeTab.path}
                onClick={() => handleTransferToOpposite(activeSelection.items, 'copy')}
                title="复制到对侧栏"
              >
                复制到对侧
              </button>
              <button
                type="button"
                className="fl-bw-btn"
                disabled={activeSelection.items.length === 0 || !oppositeTab.path}
                onClick={() => handleTransferToOpposite(activeSelection.items, 'move')}
                title="移动到对侧栏"
              >
                移动到对侧
              </button>
              <button
                type="button"
                className="fl-bw-btn"
                onClick={() => setWs((prev) => swapPanes(prev))}
                title="交换左右栏目录"
              >
                交换
              </button>
              <button
                type="button"
                className="fl-bw-btn"
                disabled={!activePath}
                onClick={() => setWs((prev) => syncOppositePane(prev))}
                title="将对侧栏同步为当前栏目录"
              >
                同步对侧
              </button>
            </>
          ) : null}

          <span className="fl-bw-sep" />

          <button
            type="button"
            className="fl-bw-btn"
            disabled={activeSelection.items.length !== 1}
            onClick={() => setRenamingId(activeSelection.items[0]!.id)}
          >
            重命名
          </button>
          <button
            type="button"
            className="fl-bw-btn"
            disabled={activeSelection.items.length === 0}
            onClick={() => handleDeleteItems(activeSelection.items, false)}
          >
            删除
          </button>
        </div>

        <div className="fl-bw-cmd-group">
          <button
            type="button"
            className={ws.showHidden ? 'fl-bw-btn is-active' : 'fl-bw-btn'}
            aria-pressed={ws.showHidden}
            onClick={() => setWs((prev) => ({ ...prev, showHidden: !prev.showHidden }))}
            title="显示或隐藏以 . 开头的隐藏文件"
          >
            隐藏文件
          </button>
          {onPromoteToProject && activePath ? (
            <button
              type="button"
              className="fl-bw-btn fl-bw-btn-accent"
              onClick={() => onPromoteToProject(activePath)}
              title="将当前目录设为项目并在项目画布中打开"
            >
              <FolderKanbanIcon size={13} />
              设为项目
            </button>
          ) : null}
          <button
            type="button"
            className="fl-bw-btn"
            onClick={() => setWs((prev) => ({ ...prev, previewOpen: !prev.previewOpen }))}
            title={ws.previewOpen ? '收起预览面板' : '展开预览面板'}
            aria-label={ws.previewOpen ? '收起预览面板' : '展开预览面板'}
          >
            {ws.previewOpen ? <PanelRightCloseIcon size={14} /> : <PanelRightIcon size={14} />}
          </button>
        </div>
      </header>

      <div className="fl-bw-body">
        {ws.sidebarOpen ? (
          <BrowserSidebar
            bridge={kernel.bridge}
            activePath={activePath}
            favorites={ws.favorites}
            favoriteGroups={ws.favoriteGroups}
            recents={ws.recents}
            projects={projects}
            onNavigate={(path) => setWs((prev) => navigatePaneTab(prev, prev.activePane, path))}
            onOpenInNewTab={(path) => setWs((prev) => addTabToPane(prev, prev.activePane, path))}
            onRemoveFavorite={(path) =>
              setWs((prev) => ({ ...prev, favorites: toggleFavorite(prev.favorites, path) }))
            }
            onAddFavoriteToGroup={handleAddFavoriteToGroup}
            onCreateFavoriteGroup={(name) =>
              setWs((prev) => ({
                ...prev,
                favoriteGroups: createFavoriteGroup(prev.favoriteGroups, name).groups,
              }))
            }
            onToggleFavoriteGroupCollapsed={(groupId) =>
              setWs((prev) => ({
                ...prev,
                favoriteGroups: toggleFavoriteGroupCollapsed(prev.favoriteGroups, groupId),
              }))
            }
            onMoveFavoriteToGroup={(path, groupId) =>
              setWs((prev) => ({
                ...prev,
                favorites: moveFavoriteToGroup(prev.favorites, path, groupId),
              }))
            }
            onOpenFavoriteManager={() => setFavoriteManagerOpen(true)}
            onPickDirectory={handlePickDirectory}
            onPathContextMenu={handleSidebarContextMenu}
          />
        ) : null}

        <div className="fl-bw-center" ref={centerRef}>
          {ws.layoutMode === 'columns' ? (
            <MillerColumnsView
              kernel={kernel}
              currentPath={activePath}
              history={activeTab.history}
              showHidden={ws.showHidden}
              refreshTick={refreshTick}
              selectedPath={activeSelection.items[0]?.path ?? null}
              clipboard={clipboard}
              renamingItemId={renamingId}
              onRenamingChange={setRenamingId}
              onRenameItem={handleRenameItem}
              onNavigate={(path) => setWs((prev) => navigatePaneTab(prev, activePaneId, path))}
              onGoBack={() => setWs((prev) => goBackPaneTab(prev, activePaneId))}
              onGoForward={() => setWs((prev) => goForwardPaneTab(prev, activePaneId))}
              onGoHistoryIndex={(idx) =>
                setWs((prev) => goHistoryIndexPaneTab(prev, activePaneId, idx))
              }
              onRefresh={bumpRefresh}
              onSelectItem={(item) =>
                setSelections((prev) => ({
                  ...prev,
                  [activePaneId]: {
                    ids: item ? new Set([item.id]) : new Set(),
                    items: item ? [item] : [],
                    summary: prev[activePaneId].summary,
                  },
                }))
              }
              onOpenItem={handleOpenItem}
              onQuickLook={handleQuickLook}
              onCreateFolder={(parentPath) => setNewFolderModal({ parentPath, name: '新建文件夹' })}
              onRenameRequest={(item) => setRenamingId(item.id)}
              onCopyItems={handleCopyItems}
              onCutItems={handleCutItems}
              onPaste={handlePaste}
              onDeleteItems={handleDeleteItems}
              onRevealPath={handleRevealPath}
              onOpenLocation={handleOpenLocation}
              onNewFileCreated={handleNewFileCreated}
              onCopyPaths={handleCopyPaths}
              onShowProperties={handleShowProperties}
              onPromoteToProject={onPromoteToProject}
              pendingSelectPath={pendingSelectPath}
              onPendingSelectConsumed={() => setPendingSelectPath(null)}
            />
          ) : ws.layoutMode === 'dual' ? (
            <div
              className="fl-bw-dual-grid"
              style={{ gridTemplateColumns: `${ws.splitRatio}fr 6px ${1 - ws.splitRatio}fr` }}
            >
              {renderPane('left')}
              <div
                className="fl-bw-splitter"
                role="separator"
                aria-orientation="vertical"
                aria-label="调整分栏比例"
                title="拖动调整左右栏宽度，双击重置 50/50"
                onPointerDown={() => {
                  draggingSplitRef.current = true;
                }}
                onDoubleClick={() => setWs((prev) => ({ ...prev, splitRatio: 0.5 }))}
              />
              {renderPane('right')}
            </div>
          ) : (
            renderPane('left')
          )}
        </div>

        {ws.previewOpen ? (
          <BrowserPreviewPanel
            ctx={kernel.ctx}
            bridge={kernel.bridge}
            currentPath={activePath}
            selectedItems={activeSelection.items}
            folderSummary={activeSelection.summary}
            isDualMode={isDual}
            onQuickLook={handleQuickLook}
            onOpenItem={handleOpenItem}
            onRevealPath={handleRevealPath}
            onRenameItem={(item) => setRenamingId(item.id)}
            onDeleteItems={(items) => handleDeleteItems(items, false)}
            onCopyItems={handleCopyItems}
            onCutItems={handleCutItems}
            onTransferToOpposite={handleTransferToOpposite}
            onPromoteToProject={onPromoteToProject}
          />
        ) : null}
      </div>

      {favoriteManagerOpen ? (
        <FavoriteManagerModal
          favorites={ws.favorites}
          favoriteGroups={ws.favoriteGroups}
          activePath={activePath}
          onClose={() => setFavoriteManagerOpen(false)}
          onAddFavorite={(path, label, groupId) =>
            setWs((prev) => ({
              ...prev,
              favorites: addFavorite(prev.favorites, path, label, groupId),
            }))
          }
          onRemoveFavorite={(path) =>
            setWs((prev) => ({
              ...prev,
              favorites: toggleFavorite(prev.favorites, path),
            }))
          }
          onRenameFavorite={(path, label) =>
            setWs((prev) => ({
              ...prev,
              favorites: renameFavorite(prev.favorites, path, label),
            }))
          }
          onMoveFavoriteToGroup={(path, groupId) =>
            setWs((prev) => ({
              ...prev,
              favorites: moveFavoriteToGroup(prev.favorites, path, groupId),
            }))
          }
          onMoveFavorite={(path, direction) =>
            setWs((prev) => ({
              ...prev,
              favorites: moveFavorite(prev.favorites, path, direction),
            }))
          }
          onCreateGroup={(name) =>
            setWs((prev) => ({
              ...prev,
              favoriteGroups: createFavoriteGroup(prev.favoriteGroups, name).groups,
            }))
          }
          onRenameGroup={(groupId, name) =>
            setWs((prev) => ({
              ...prev,
              favoriteGroups: renameFavoriteGroup(prev.favoriteGroups, groupId, name),
            }))
          }
          onDeleteGroup={(groupId) =>
            setWs((prev) => {
              const next = deleteFavoriteGroup(prev.favoriteGroups, prev.favorites, groupId);
              return { ...prev, favoriteGroups: next.groups, favorites: next.favorites };
            })
          }
          onMoveGroup={(groupId, direction) =>
            setWs((prev) => ({
              ...prev,
              favoriteGroups: moveFavoriteGroup(prev.favoriteGroups, groupId, direction),
            }))
          }
        />
      ) : null}

      <BrowserContextMenu
        kernel={kernel}
        request={sidebarMenu}
        isDualMode={isDual}
        clipboard={clipboard}
        onClose={() => setSidebarMenu(null)}
        onRefresh={bumpRefresh}
        onNavigate={(path) => setWs((prev) => navigatePaneTab(prev, prev.activePane, path))}
        onAddTab={(path) => setWs((prev) => addTabToPane(prev, prev.activePane, path))}
        onOpenItem={handleOpenItem}
        onQuickLook={handleQuickLook}
        onRenameStart={(item) => setRenamingId(item.id)}
        onCopyItems={handleCopyItems}
        onCutItems={handleCutItems}
        onPaste={handlePaste}
        onCreateFolder={(parentPath) => setNewFolderModal({ parentPath, name: '新建文件夹' })}
        onDeleteItems={handleDeleteItems}
        onRevealPath={handleRevealPath}
        onOpenLocation={handleOpenLocation}
        onNewFileCreated={handleNewFileCreated}
        onOpenInOpposite={
          isDual ? (path) => setWs((prev) => navigatePaneTab(prev, oppositePaneId, path)) : undefined
        }
        onPromoteToProject={onPromoteToProject}
        onToggleFavorite={(path) =>
          setWs((prev) => ({ ...prev, favorites: toggleFavorite(prev.favorites, path) }))
        }
        isFavoritePath={Boolean(
          sidebarMenu?.currentPath &&
            ws.favorites.some(
              (f) =>
                defaultNormalizePath(f.path) === defaultNormalizePath(sidebarMenu.currentPath),
            ),
        )}
      />

      {newFolderModal ? (
        <div
          className="fl-bw-modal-backdrop"
          onClick={() => setNewFolderModal(null)}
        >
          <form
            className="fl-bw-modal"
            role="dialog"
            aria-label="新建文件夹"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              void handleCreateFolderSubmit();
            }}
          >
            <h3>新建文件夹</h3>
            <small>{newFolderModal.parentPath}</small>
            <input
              autoFocus
              type="text"
              placeholder="输入文件夹名称…"
              value={newFolderModal.name}
              onChange={(e) =>
                setNewFolderModal((prev) => (prev ? { ...prev, name: e.target.value } : null))
              }
            />
            <div className="fl-bw-modal-actions">
              <button type="button" onClick={() => setNewFolderModal(null)}>
                取消
              </button>
              <button type="submit" className="is-primary" disabled={!newFolderModal.name.trim()}>
                创建
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
