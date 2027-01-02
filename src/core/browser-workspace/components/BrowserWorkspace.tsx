import { ArrowLeftIcon, ArrowRightIcon, Columns2Icon, LayoutDashboardIcon, LinkIcon, RotateCwIcon, SquareIcon,
  ArchiveIcon, ClipboardIcon, CopyIcon, FileTextIcon, FolderKanbanIcon, FolderPlusIcon, PencilIcon, ScissorsIcon, TrashIcon, UndoIcon,
} from '@shared/icons';
import { EmbeddedWorkspace } from '@core/shell/WorkspaceScope';
import { WorkspaceFrame } from '@core/shell/WorkspaceFrame';
import { toolbar, shortcuts } from '../../services/filePreferences';
import { tabSettings } from '../logic/tabSettings';
import { copyFilePaths } from '../../file-tools/copyFilePaths';
import { createPortal } from 'react-dom';
import { OpenFolderProjectButton, BrowserHeaderSearch } from './BrowserHeaderActions';
import { CommandMenu, RailToggle } from '../../shell/WorkspaceControls';
import { toPhysicalScreenPos } from '../../file-tools/nativeMenu';
import { FileTools } from '../../file-tools/FileTools';
import { DropChoice } from '../../file-tools/DropChoice';
import { useExternalFileDrop } from '../../file-tools/externalDrop';
import { getShelfItems, isShelfOpen, subscribeShelf, toggleShelfOpen } from '../../file-tools/shelf';
import { useFileOperations } from '../../file-tools/useFileOperations';
import { FileOperationsScope } from '../../file-tools/FileOperations';
import { referencePathValid, type BrowserFolderReferenceTarget } from '../../shell/folderReference';
import { resolveBrowserReferencePath } from '../logic/referencePath';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { IPC_COMMANDS } from '@shared/protocol';
import { defaultNormalizePath, type FileBrowserItem } from '../../file-browser';
import type { FrontendKernel } from '../../kernel/kernel';
import { getParentPath, loadProjects, type ProjectRecord } from '../../shell/projectStore';
import {
  addFavorite,
  addTabToPane,
  closeOtherTabsInPane,
  closeTabInPane,
  closeTabsToRightInPane,
  createFavoriteGroup,
  createInitialWorkspaceState,
  deleteFavoriteGroup,
  duplicateTabInPane,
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
  reorderTabInPane,
  saveBrowserWorkspaceState,
  subscribeBrowserVisibility,
  swapPanes,
  switchTabInPane,
  syncOppositePane,
  toggleFavorite,
  toggleFavoriteGroupCollapsed,
  updateActiveTab,
} from '../logic/store';
import { BrowserContextMenu, type BrowserContextMenuRequest } from './BrowserContextMenu';
import { BrowserPane } from './BrowserPane';
import { BrowserPreviewPanel } from './BrowserPreviewPanel';
import { BrowserSidebar } from './BrowserSidebar';
import { FavoriteManagerModal } from './FavoriteManagerModal';
import { MillerColumnsView } from './MillerColumnsView';
import type { BrowserLayoutMode, BrowserWorkspaceState, PaneId } from '../types';
import '../browser-workspace.css';
import '../browser-header.css';

export interface BrowserWorkspaceProps {
  kernel: FrontendKernel;
  searchHost?: HTMLElement | null;
  externalPathRequest?: { path: string; nonce: number; newTab?: boolean } | null;
  onPromoteToProject?: (path: string) => void;
  folderReferenceTarget?: BrowserFolderReferenceTarget | null;
  /** Transient embedded presentation of the very same browser. */
  focusedDirectory?: { initialPath: string; onPathChange?: (path: string) => void };
}

const EMPTY_SUMMARY = { folders: 0, files: 0, totalBytes: 0 };
const EMPTY_SELECTION = new Set<string>();
const EMPTY_ACTIVE_SELECTION = {
  ids: EMPTY_SELECTION,
  items: [] as FileBrowserItem[],
  scope: undefined,
};

export function BrowserWorkspace(props: BrowserWorkspaceProps) {
  return (
    <FileOperationsScope kernel={props.kernel} showFloatingShelfTrigger={Boolean(props.focusedDirectory)}>
      {props.focusedDirectory ? (
        <EmbeddedWorkspace>
          <BrowserWorkspaceView {...props} />
        </EmbeddedWorkspace>
      ) : (
        <BrowserWorkspaceView {...props} />
      )}
    </FileOperationsScope>
  );
}

function BrowserWorkspaceView({
  kernel,
  externalPathRequest,
  searchHost,
  onPromoteToProject,
  folderReferenceTarget,
  focusedDirectory,
}: BrowserWorkspaceProps) {
  const focused = Boolean(focusedDirectory);
  const dropRoot = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [fallbackSearchHost, setFallbackSearchHost] = useState<HTMLDivElement | null>(null);
  const [columnFilter, setColumnFilter] = useState('');
  const [ws, setWs] = useState<BrowserWorkspaceState>(() =>
    focusedDirectory
      ? {
          ...createInitialWorkspaceState(focusedDirectory.initialPath),
          layoutMode: 'single',
          activePane: 'left',
          sidebarOpen: false,
          previewOpen: false,
          showHidden: loadBrowserWorkspaceState().showHidden,
        }
      : loadBrowserWorkspaceState(),
  );
  const {
    clipboard,
    systemClipboardHasFiles,
    refreshTick,
    bumpRefresh,
    canUndo,
    undoLabel,
    handleUndo,
    handleQuickLook,
    handleOpenItem,
    handleRevealPath,
    handleRenameItem,
    handleDeleteItems: deleteItems,
    handleCopyItems,
    handleCutItems,
    handleTransferPaths,
    handlePaste,
    createFolder,
    createFile,
  } = useFileOperations();
  const shelfItems = useSyncExternalStore(subscribeShelf, getShelfItems, getShelfItems);
  const shelfOpen = useSyncExternalStore(subscribeShelf, isShelfOpen, isShelfOpen);
  const [projects, setProjects] = useState<ProjectRecord[]>(() => loadProjects());
  const [fileToolsRequest, setFileToolsRequest] = useState<{
    op: 'rename';
    paths: string[];
    items: readonly FileBrowserItem[];
    nonce: number;
  } | null>(null);
  const closedTabsRef = useRef<Array<{ paneId: PaneId; path: string }>>([]);

  // Per-pane selection tracking
  const [folderSummary, setFolderSummary] = useState(EMPTY_SUMMARY);
  const [selections, setSelections] = useState<Record<PaneId, {
    ids: Set<string>;
    items: FileBrowserItem[];
    scope?: string;
  }>>({
    left: { ids: new Set(), items: [] },
    right: { ids: new Set(), items: [] },
  });
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [pendingSelectPath, setPendingSelectPath] = useState<{
    path: string;
    rename?: boolean;
  } | null>(null);
  const [sidebarMenu, setSidebarMenu] = useState<BrowserContextMenuRequest | null>(null);
  const [favoriteManagerOpen, setFavoriteManagerOpen] = useState(false);
  const [syncBrowse, setSyncBrowse] = useState(false);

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

  useEffect(
    () => (focused ? undefined : kernel.ui.registerSettings(tabSettings)),
    [kernel, focused],
  );
  const [barCreate] = toolbar.create.useValue();
  const [barClipboard] = toolbar.clipboard.useValue();
  const [barEdit] = toolbar.edit.useValue();
  const [barDual] = toolbar.dual.useValue();
  const [barTools] = toolbar.tools.useValue();
  const [barProject] = toolbar.project.useValue();
  const [createKey] = shortcuts.create.useValue();
  const { layoutMode, showHidden, sidebarOpen, previewOpen } = ws;
  const changeLayout = useCallback((mode: BrowserLayoutMode) => {
    setWs((prev) => ({
      ...prev,
      layoutMode: mode,
      activePane: mode === 'single' ? 'left' : prev.activePane,
    }));
  }, []);
  useEffect(
    () =>
      focused
        ? undefined
        : kernel.ui.registerSettings({
            id: 'browser',
            title: '文件浏览',
            order: 20,
            reset: () =>
              setWs((prev) => ({
                ...prev,
                layoutMode: 'dual',
                showHidden: false,
                sidebarOpen: true,
                previewOpen: true,
              })),
            fields: [
              {
                type: 'select',
                label: '浏览布局',
                value: layoutMode,
                options: layoutButtons.map(({ mode, label }) => ({ id: mode, label })),
                change: (value) => {
                  const button = layoutButtons.find((b) => b.mode === value);
                  if (button) changeLayout(button.mode);
                },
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
    [kernel, focused, layoutButtons, changeLayout, layoutMode, showHidden, sidebarOpen, previewOpen],
  );

  // The embedded browser shares visibility, but never saves its own navigation.
  useEffect(() => {
    if (!focused) return;
    return subscribeBrowserVisibility((next) => {
      setWs(prev => prev.showHidden === next ? prev : { ...prev, showHidden: next });
    });
  }, [focused]);

  // Persist workspace state to localStorage
  useEffect(() => {
    if (!focused) saveBrowserWorkspaceState(ws);
  }, [ws, focused]);

  // Bootstrap first drive if panes are empty
  useEffect(() => {
    if (focused) return;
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
  }, [kernel.bridge, focused, ws.panes.left, ws.panes.right]);

  // Handle external navigation requests (e.g., "Browse Project Root" from AppShell)
  useEffect(() => {
    if (focused || !externalPathRequest || !externalPathRequest.path) return;
    if (lastExtNonceRef.current === externalPathRequest.nonce) return;
    lastExtNonceRef.current = externalPathRequest.nonce;
    setWs((prev) => {
      // A new tab must be visible even if the last browse mode was Miller
      // (which has no tab strip) or single-pane with an old right-pane focus.
      const mode =
        externalPathRequest.newTab && prev.layoutMode === 'columns' ? 'dual' : prev.layoutMode;
      const pane = mode === 'single' ? 'left' : prev.activePane;
      const base = { ...prev, layoutMode: mode, activePane: pane };
      return (externalPathRequest.newTab ? addTabToPane : navigatePaneTab)(
        base,
        pane,
        externalPathRequest.path,
      );
    });
    setProjects(loadProjects());
  }, [externalPathRequest, focused]);

  // Resizable splitter pointer handlers
  useEffect(() => {
    if (focused) return;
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
  }, [focused]);

  const activePaneId = focused || ws.layoutMode === 'single' ? 'left' : ws.activePane;
  const oppositePaneId: PaneId = activePaneId === 'left' ? 'right' : 'left';
  const activeTab = getActiveTab(ws.panes[activePaneId]);
  const oppositeTab = getActiveTab(ws.panes[oppositePaneId]);
  const activePath = activeTab.path;
  const activeScope = activeTab.id + '|' + defaultNormalizePath(activePath);
  const matchedProject = useMemo(() => {
    if (focused || !activePath) return null;
    const key = defaultNormalizePath(activePath);
    return projects.find((proj) => defaultNormalizePath(proj.rootPath) === key) ?? null;
  }, [focused, activePath, projects]);
  // File commands must not act on a selection belonging to a previous tab/path.
  const activeSelection =
    selections[activePaneId].scope === activeScope
      ? selections[activePaneId]
      : EMPTY_ACTIVE_SELECTION;
  const notifyFocusedPath = focusedDirectory?.onPathChange;
  useEffect(() => {
    notifyFocusedPath?.(activePath);
  }, [activePath, notifyFocusedPath]);
  const referencePath = resolveBrowserReferencePath(activePath, activeSelection.items);
  const [referencePending, setReferencePending] = useState(false);
  const referenceBusy = useRef(false);
  const [referenceMessage, setReferenceMessage] = useState('');
  const handleAddFolderReference = async () => {
    if (
      referenceBusy.current ||
      !folderReferenceTarget ||
      !referencePath ||
      !referencePathValid(referencePath)
    )
      return;
    referenceBusy.current = true;
    setReferencePending(true);
    setReferenceMessage('正在检查目录…');
    try {
      const result = await folderReferenceTarget.add(referencePath);
      setReferenceMessage(result.message);
    } catch {
      setReferenceMessage('未添加目录，请检查当前项目及目录权限');
    } finally {
      referenceBusy.current = false;
      setReferencePending(false);
    }
  };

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

  const [incoming, setIncoming] = useState<{ paths: string[]; target: string } | null>(null);
  const transferIncoming = (mode: 'copy' | 'move') => {
    setIncoming(null);
    if (incoming && !dropRoot.current?.closest('[hidden], [inert]')) {
      void handleTransferPaths(incoming.paths, incoming.target, mode);
    }
  };

  useExternalFileDrop(kernel.bridge.isTauri(), target =>
    (target.kind === 'dir' || target.kind === 'favorite' || target.kind === 'pick-dir') &&
    target.element.closest('[data-external-browser]') === dropRoot.current, (paths, target) => {
    if (target.kind === 'dir' && target.path) {
      setIncoming({ paths, target: target.path });
    } else if (target.kind === 'pick-dir') {
      // With no open directory there is no legitimate default copy destination.
      const pane = target.element.dataset.dropPickDir;
      if (pane !== 'left' && pane !== 'right') return;
      void kernel.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, { title: '选择拖入文件的目标文件夹' }).then(({path}) => {
        if (!path || !target.element.isConnected || target.element.closest('[hidden]') ||
            target.element.dataset.dropPickDir !== pane) return;
        setWs(prev => navigatePaneTab(prev, pane, path));
        setIncoming({ paths, target: path });
      }).catch(() => kernel.ui.pushToast('未能选择目标文件夹', 'error'));
    } else if (target.kind === 'favorite') {
      for (const p of paths) {
        handleAddFavoriteToGroup(p, target.groupId);
      }
      kernel.ui.pushToast(`已将 ${paths.length} 项加入收藏夹`, 'success', 1400);
    }
  });

  const handleDeleteItems = useCallback(
    (items: readonly FileBrowserItem[], permanent = false) => {
      deleteItems(items, permanent, () =>
        setSelections((prev) => ({
          ...prev,
          [activePaneId]: { ids: new Set(), items: [] },
        })),
      );
    },
    [deleteItems, activePaneId],
  );

  const handleCopyPaths = useCallback(
    (items: readonly FileBrowserItem[], quoted: boolean, fallbackPath?: string) => {
      copyFilePaths(kernel, items, quoted, fallbackPath);
    },
    [kernel],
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
        classic: event.shiftKey,
        x: event.clientX,
        y: event.clientY,
        screenX,
        screenY,
        targetKind: 'one',
        items: [item],
        currentPath: path,
      };

      setSidebarMenu(nextRequest);
    },
    [],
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

  const handlePickDirectory = useCallback(() => {
    void kernel.bridge
      .invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, { title: '选择要浏览的文件夹' })
      .then((res) => {
        if (res.path) {
          setWs((prev) => navigatePaneTab(prev, prev.activePane, res.path!));
        }
      });
  }, [kernel.bridge]);

  const isDual = !focused && ws.layoutMode === 'dual';
  const showEditActions =
    ((barClipboard || barEdit) && activeSelection.items.length > 0) ||
    (barClipboard && (!!clipboard?.paths.length || systemClipboardHasFiles));

  const columns = !focused && ws.layoutMode === 'columns';
  const sharedSearch = !focused && <BrowserHeaderSearch inputRef={searchRef} columns={columns}
    pane={isDual ? activePaneId : undefined} query={columns ? columnFilter : activeTab.query}
    onChange={columns ? setColumnFilter : (query) =>
      setWs((prev) => updateActiveTab(prev, activePaneId, (tab) => ({ ...tab, query })))} />;

  const host = searchHost ?? fallbackSearchHost;
  // Keep the input in its pane's React event chain even though it is visually
  // in the title bar: Ctrl+L, Alt+Up and other native pane shortcuts still work.
  const searchPortal = host && sharedSearch ? createPortal(sharedSearch, host) : null;

  const renderPane = (paneId: PaneId) => {
    const opp: PaneId = paneId === 'left' ? 'right' : 'left';
    const paneTab = getActiveTab(ws.panes[paneId]);
    const paneProject = !focused && paneTab.path
      ? projects.find((project) => defaultNormalizePath(project.rootPath) === defaultNormalizePath(paneTab.path)) : null;
    const paneScope = paneTab.id + '|' + defaultNormalizePath(paneTab.path);
    return (
      <BrowserPane
        kernel={kernel}
        paneId={paneId}
        paneState={ws.panes[paneId]}
        isActive={activePaneId === paneId}
        isDualMode={isDual}
        compactHeader={!focused}
        searchPortal={activePaneId === paneId ? searchPortal : null}
        addressProjectAction={<OpenFolderProjectButton project={paneProject} onOpen={onPromoteToProject} />}
        showHidden={ws.showHidden}
        clipboard={clipboard}
        refreshTick={refreshTick}
        selectedIds={
          selections[paneId].scope === paneScope ? selections[paneId].ids : EMPTY_SELECTION
        }
        renamingItemId={activePaneId === paneId ? renamingId : null}
        onActivate={() =>
          setWs((prev) => (prev.activePane === paneId ? prev : { ...prev, activePane: paneId }))
        }
        onSwitchTab={(tabId) => setWs((prev) => switchTabInPane(prev, paneId, tabId))}
        onAddTab={(path) => setWs((prev) => addTabToPane(prev, paneId, path))}
        onCloseTab={(tabId) =>
          setWs((prev) => {
            const tab = prev.panes[paneId].tabs.find((t) => t.id === tabId);
            if (tab && prev.panes[paneId].tabs.length > 1) {
              closedTabsRef.current = [{ paneId, path: tab.path }, ...closedTabsRef.current].slice(0, 20);
            }
            return closeTabInPane(prev, paneId, tabId);
          })
        }
        onDuplicateTab={(tabId) => setWs((prev) => duplicateTabInPane(prev, paneId, tabId))}
        onCloseOtherTabs={(tabId) => setWs((prev) => closeOtherTabsInPane(prev, paneId, tabId))}
        onCloseTabsToRight={(tabId) => setWs((prev) => closeTabsToRightInPane(prev, paneId, tabId))}
        onReorderTab={(fromId, toId) => setWs((prev) => reorderTabInPane(prev, paneId, fromId, toId))}
        onUndo={() => void handleUndo()}
        onBatchRename={(items) =>
          setFileToolsRequest({
            op: 'rename',
            paths: items.map((it) => it.path),
            items,
            nonce: Date.now(),
          })
        }
        onNavigate={(path) =>
          setWs((prev) => {
            const curPath = getActiveTab(prev.panes[paneId]).path;
            let next = navigatePaneTab(prev, paneId, path);
            if (syncBrowse && isDual && curPath) {
              const oppPath = getActiveTab(prev.panes[opp]).path;
              const normCur = defaultNormalizePath(curPath);
              const normNext = defaultNormalizePath(path);
              if (oppPath && normNext.startsWith(`${normCur}/`)) {
                const rel = path.slice(curPath.replace(/[\\/]+$/, '').length + 1);
                const sep = oppPath.includes('\\') ? '\\' : '/';
                next = navigatePaneTab(next, opp, `${oppPath.replace(/[\\/]+$/, '')}${sep}${rel}`);
              } else if (oppPath && normCur === `${normNext}/${normCur.split('/').pop()}`) {
                const oppParent = getParentPath(oppPath);
                if (oppParent) next = navigatePaneTab(next, opp, oppParent);
              }
            }
            return next;
          })
        }
        onGoBack={() => setWs((prev) => goBackPaneTab(prev, paneId))}
        onGoForward={() => setWs((prev) => goForwardPaneTab(prev, paneId))}
        onGoHistoryIndex={(idx) => setWs((prev) => goHistoryIndexPaneTab(prev, paneId, idx))}
        onRefresh={bumpRefresh}
        onUpdateTab={(updater) => setWs((prev) => updateActiveTab(prev, paneId, updater))}
        onSummaryChange={activePaneId === paneId ? setFolderSummary : undefined}
        onSelectionChange={(ids, items) =>
          setSelections((prev) => ({
            ...prev,
            [paneId]: { ids, items, scope: paneScope },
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
        onCreateFolder={createFolder}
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
      className={focused ? "fl-bw-shell" : "fl-bw-shell fl-bw-shell--main"}
      data-testid={focused ? 'focused-folder-browser' : 'browser-workspace'}
      ref={dropRoot}
      data-external-browser=""
      data-browser-path={activePath}
      onKeyDownCapture={(e) => {
        if (focused || e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey ||
            e.key.toLowerCase() !== 'f' || (e.target as HTMLElement).closest('[role="dialog"], dialog')) return;
        e.preventDefault(); e.stopPropagation();
        searchRef.current?.focus(); searchRef.current?.select();
      }}
      onKeyDown={(e) => {
        const target = e.target as HTMLElement | null;
        const isEditable =
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable);
        if (!focused && !isEditable && (e.ctrlKey || e.metaKey) && !e.altKey) {
          const k = e.key.toLowerCase();
          if (k === 't' && !e.shiftKey) {
            e.preventDefault();
            setWs((prev) => addTabToPane(prev, activePaneId, activePath));
            return;
          }
          if (k === 't' && e.shiftKey) {
            const last = closedTabsRef.current.shift();
            if (last) {
              e.preventDefault();
              setWs((prev) => addTabToPane(prev, last.paneId, last.path));
            }
            return;
          }
          if (k === 'w' && !e.shiftKey) {
            const pane = ws.panes[activePaneId];
            if (pane.tabs.length > 1) {
              e.preventDefault();
              const cur = getActiveTab(pane);
              closedTabsRef.current = [{ paneId: activePaneId, path: cur.path }, ...closedTabsRef.current].slice(0, 20);
              setWs((prev) => closeTabInPane(prev, activePaneId, cur.id));
            }
            return;
          }
          if (e.key === 'Tab') {
            const pane = ws.panes[activePaneId];
            if (pane.tabs.length > 1) {
              e.preventDefault();
              const idx = pane.tabs.findIndex((t) => t.id === pane.activeTabId);
              const nextIdx = (idx + (e.shiftKey ? -1 : 1) + pane.tabs.length) % pane.tabs.length;
              const nextTab = pane.tabs[nextIdx];
              if (nextTab) setWs((prev) => switchTabInPane(prev, activePaneId, nextTab.id));
            }
            return;
          }
        }
        if (e.key === 'Tab' && isDual) {
          if (
            target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.tagName === 'SELECT' ||
              target.tagName === 'BUTTON' ||
              target.tagName === 'SUMMARY' ||
              target.getAttribute('role') === 'separator')
          ) {
            return;
          }
          e.preventDefault();
          setWs((prev) => ({ ...prev, activePane: prev.activePane === 'left' ? 'right' : 'left' }));
        }
      }}
    >
      <WorkspaceFrame
        layout="browser"
        getSelectedPaths={() => activeSelection.items.map(item => item.path)}
        getSelectedItems={() => activeSelection.items}

        toolbar={
          <>
            <div className="fl-bw-cmd-group fl-bw-main-command-group">
              {!focused && (
                <>
                  <RailToggle
                    className="fl-bw-btn"
                    side="left"
                    label="导航栏"
                    open={ws.sidebarOpen}
                    onToggle={() => setWs((prev) => ({ ...prev, sidebarOpen: !prev.sidebarOpen }))}
                  />

                  <div className="fl-bw-segmented" role="group" aria-label="浏览布局">
                    {layoutButtons.map((b) => (
                      <button
                        key={b.mode}
                        type="button"
                        aria-pressed={ws.layoutMode === b.mode}
                        onClick={() => changeLayout(b.mode)}
                      >
                        {b.mode === 'single' ? <SquareIcon size={14} aria-hidden="true" />
                          : b.mode === 'dual' ? <Columns2Icon size={14} aria-hidden="true" />
                          : <LayoutDashboardIcon size={14} aria-hidden="true" />}
                        {b.label}
                      </button>
                    ))}
                  </div>
                </>
              )}

              <span className="fl-bw-sep" />
              {barCreate && (
                <button
                  type="button"
                  className="fl-bw-btn"
                  disabled={!activePath}
                  onClick={() => createFolder(activePath)}
                  title={createKey === 'off' ? '新建文件夹' : '新建文件夹 (' + createKey + ')'}
                >
                  <FolderPlusIcon size={13} />
                  新建文件夹
                </button>
              )}
              <button
                type="button"
                className="fl-bw-btn"
                disabled={!activePath}
                onClick={() => createFile(activePath)}
                title="在当前目录新建文件"
              >
                <FileTextIcon size={13} />
                新建文件
              </button>
              <button
                type="button"
                className="fl-bw-btn"
                disabled={!canUndo}
                aria-label="撤销磁盘操作"
                onClick={() => void handleUndo()}
                title={canUndo ? `撤销：${undoLabel} (Ctrl+Z)` : '无可撤销的磁盘操作 (Ctrl+Z)'}
              >
                <UndoIcon size={13} />
                撤销
              </button>
              {isDual && barDual ? (
                <CommandMenu label={<><Columns2Icon size={14} aria-hidden="true" /> 双栏操作</>}>
                  <button
                    type="button"
                    className="fl-bw-btn"
                    disabled={activeSelection.items.length === 0 || !oppositeTab.path}
                    onClick={() => handleTransferToOpposite(activeSelection.items, 'copy')}
                    title="复制到对侧栏"
                  >
                    <CopyIcon size={14} aria-hidden="true" /> 复制到对侧
                  </button>
                  <button
                    type="button"
                    className="fl-bw-btn"
                    disabled={activeSelection.items.length === 0 || !oppositeTab.path}
                    onClick={() => handleTransferToOpposite(activeSelection.items, 'move')}
                    title="移动到对侧栏"
                  >
                    <ArrowRightIcon size={14} aria-hidden="true" /> 移动到对侧
                  </button>
                  <button
                    type="button"
                    className="fl-bw-btn"
                    onClick={() => setWs((prev) => swapPanes(prev))}
                    title="交换左右栏目录"
                  >
                    <ArrowLeftIcon size={14} aria-hidden="true" /> 交换
                  </button>
                  <button
                    type="button"
                    className="fl-bw-btn"
                    disabled={!activePath}
                    onClick={() => setWs((prev) => syncOppositePane(prev))}
                    title="将对侧栏同步为当前栏目录"
                  >
                    <RotateCwIcon size={14} aria-hidden="true" /> 同步对侧
                  </button>
                  <button
                    type="button"
                    className="fl-bw-btn"
                    aria-pressed={syncBrowse}
                    onClick={() => setSyncBrowse((v) => !v)}
                    title="开启后，左右栏按相对子目录同步进入/返回"
                  >
                    <LinkIcon size={14} aria-hidden="true" /> {syncBrowse ? '同步漫游：开' : '同步漫游：关'}
                  </button>
                </CommandMenu>
              ) : null}
              {showEditActions && (
                <>
                  <span className="fl-bw-sep" />
                  <div className="fl-bw-edit-actions" role="group" aria-label="编辑文件">
                    {barClipboard && (
                      <>
                        <button
                          type="button"
                          className="fl-bw-btn"
                          aria-label="复制"
                          title="复制"
                          disabled={activeSelection.items.length === 0}
                          onClick={() => handleCopyItems(activeSelection.items)}
                        >
                          <CopyIcon size={15} />
                        </button>
                        <button
                          type="button"
                          className="fl-bw-btn"
                          aria-label="剪切"
                          title="剪切"
                          disabled={activeSelection.items.length === 0}
                          onClick={() => handleCutItems(activeSelection.items)}
                        >
                          <ScissorsIcon size={15} />
                        </button>
                        <button
                          type="button"
                          className="fl-bw-btn"
                          aria-label="粘贴"
                          title="粘贴"
                          disabled={
                            ((!clipboard || clipboard.paths.length === 0) && !systemClipboardHasFiles) ||
                            !activePath
                          }
                          onClick={() => handlePaste(activePath)}
                        >
                          <ClipboardIcon size={15} />
                        </button>
                      </>
                    )}
                    {barEdit && (
                      <>
                        <button
                          type="button"
                          className="fl-bw-btn"
                          aria-label="重命名"
                          title="重命名"
                          disabled={activeSelection.items.length !== 1}
                          onClick={() => setRenamingId(activeSelection.items[0]!.id)}
                        >
                          <PencilIcon size={15} />
                        </button>
                        <button
                          type="button"
                          className="fl-bw-btn"
                          aria-label="删除"
                          title="删除"
                          disabled={activeSelection.items.length === 0}
                          onClick={() => handleDeleteItems(activeSelection.items, false)}
                        >
                          <TrashIcon size={15} />
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>

          </>
        }
        toolbarEnd={
          <>
            {!focused && !searchHost && <div className="fl-bw-fallback-search" ref={setFallbackSearchHost} />}
            <div className="fl-bw-cmd-group fl-bw-end-actions">
              {barTools && (
                <>
                  <FileTools
                    className="fl-bw-btn"
                    bridge={kernel.bridge}
                    state={kernel.state}
                    ui={kernel.ui}
                    items={activeSelection.items}
                    refresh={bumpRefresh}
                    openRequest={fileToolsRequest}
                    paths={
                      activeSelection.items.length
                        ? activeSelection.items.map((it) => it.path)
                        : activePath
                          ? [activePath]
                          : []
                    }
                    pair={
                      isDual && activePath && oppositeTab.path
                        ? [activePath, oppositeTab.path]
                        : undefined
                    }
                  />
                </>
              )}
              {barProject && (
                <CommandMenu label={<><FolderKanbanIcon size={14} aria-hidden="true" /> 项目操作</>} align="end">
                  <button
                    type="button"
                    className="fl-bw-btn"
                    data-testid="browser-add-folder-reference"
                    aria-label="添加到画布作为参考"
                    disabled={
                      !folderReferenceTarget ||
                      !referencePath ||
                      !referencePathValid(referencePath) ||
                      referencePending
                    }
                    title={
                      !folderReferenceTarget
                        ? '请先打开一个可编辑项目的画布'
                        : !referencePath
                          ? '请选择单个文件夹或取消多选'
                          : !referencePathValid(referencePath)
                            ? '所选不是可引用的目录'
                            : `把 ${referencePath} 作为引用添加到当前项目「${folderReferenceTarget.projectName}」`
                    }
                    onClick={() => void handleAddFolderReference()}
                  >
                    <FolderPlusIcon size={13} />
                    {referencePending ? '正在添加…' : '添加到画布作为参考'}
                  </button>
                  {onPromoteToProject && activePath ? (
                    <button
                      type="button"
                      className="fl-bw-btn"
                      onClick={() => onPromoteToProject(activePath)}
                      title="将当前目录设为项目并在项目画布中打开"
                    >
                      <FolderKanbanIcon size={13} />
                      设为项目
                    </button>
                  ) : null}
                </CommandMenu>
              )}
              <button
                type="button"
                className="fl-bw-btn"
                aria-pressed={shelfOpen}
                onClick={toggleShelfOpen}
                title="打开或收起跨工作区临时文件收集篮" data-drop-shelf=""
              >
                <ArchiveIcon size={13} />
                {shelfItems.length > 0 ? `收集篮 (${shelfItems.length})` : '收集篮'}
              </button>
            </div>
          <RailToggle
            className="fl-bw-btn"
            side="right"
            label="预览面板"
            open={ws.previewOpen}
            onToggle={() => setWs((prev) => ({ ...prev, previewOpen: !prev.previewOpen }))}
          />
          </>
        }
        left={
          !focused &&
          ws.sidebarOpen && {
            label: '调整导航栏宽度',
            content: (
              <BrowserSidebar
                showHidden={showHidden}
                collapsedSections={ws.collapsedSections}
                onSectionsChange={(collapsedSections) => setWs((prev) => ({ ...prev, collapsedSections }))}
                bridge={kernel.bridge}
                activePath={activePath}
                favorites={ws.favorites}
                favoriteGroups={ws.favoriteGroups}
                recents={ws.recents}
                projects={projects}
                onNavigate={(path) => setWs((prev) => navigatePaneTab(prev, prev.activePane, path))}
                onOpenInNewTab={(path) =>
                  setWs((prev) => addTabToPane(prev, prev.activePane, path))
                }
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
            ),
          }
        }
        center={
          <>
            <div className="fl-bw-center" ref={centerRef}>
              {columns && searchPortal}
              {!focused && ws.layoutMode === 'columns' ? (
                <MillerColumnsView
                  filterQuery={columnFilter}
                  addressProjectAction={<OpenFolderProjectButton project={matchedProject} onOpen={onPromoteToProject} />}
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
                  onSummaryChange={setFolderSummary}
                  onSelectItem={(item) =>
                    setSelections((prev) => ({
                      ...prev,
                      [activePaneId]: {
                        ids: item ? new Set([item.id]) : new Set(),
                        items: item ? [item] : [],
                        scope: activeScope,
                      },
                    }))
                  }
                  onOpenItem={handleOpenItem}
                  onQuickLook={handleQuickLook}
                  onCreateFolder={createFolder}
                  onRenameRequest={(item) => setRenamingId(item.id)}
                  onCopyItems={handleCopyItems}
                  onCutItems={handleCutItems}
                  onPaste={handlePaste}
                  onDeleteItems={handleDeleteItems}
                  onDropPaths={(sourcePaths, targetDir, mode) => {
                    void handleTransferPaths(sourcePaths, targetDir, mode);
                  }}
                  onUndo={() => void handleUndo()}
                  onSelectionChange={(ids, items) =>
                    setSelections((prev) => ({
                      ...prev,
                      [activePaneId]: { ids, items, scope: activeScope },
                    }))
                  }
                  onRevealPath={handleRevealPath}
                  onOpenLocation={handleOpenLocation}
                  onNewFileCreated={handleNewFileCreated}
                  onCopyPaths={handleCopyPaths}
                  onShowProperties={handleShowProperties}
                  onPromoteToProject={onPromoteToProject}
                  pendingSelectPath={pendingSelectPath}
                  onPendingSelectConsumed={() => setPendingSelectPath(null)}
                />
              ) : isDual ? (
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
                    tabIndex={0}
                    aria-valuemin={20}
                    aria-valuemax={80}
                    aria-valuenow={Math.round(ws.splitRatio * 100)}
                    title="拖动或用左右键调整分栏，双击均分"
                    onKeyDown={(event) => {
                      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                      event.preventDefault();
                      const delta = event.key === 'ArrowLeft' ? -0.05 : 0.05;
                      setWs((prev) => ({
                        ...prev,
                        splitRatio: Math.min(0.8, Math.max(0.2, prev.splitRatio + delta)),
                      }));
                    }}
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
          </>
        }
        right={
          ws.previewOpen && {
            label: '调整预览面板宽度',
            content: (
              <BrowserPreviewPanel
                ctx={kernel.ctx}
                bridge={kernel.bridge}
                currentPath={activePath}
                selectedItems={activeSelection.items}
                folderSummary={folderSummary}
                matchedProject={matchedProject}
                isDualMode={isDual}
                onQuickLook={handleQuickLook}
                onOpenItem={handleOpenItem}
                onRevealPath={handleRevealPath}
                onCopyPath={(p) => handleCopyPaths([], false, p)}
                onRenameItem={(item) => setRenamingId(item.id)}
                onDeleteItems={(items) => handleDeleteItems(items, false)}
                onCopyItems={handleCopyItems}
                onCutItems={handleCutItems}
                onTransferToOpposite={handleTransferToOpposite}
                onPromoteToProject={onPromoteToProject}
              />
            ),
          }
        }
        status={
          <>
            <span>已选 {activeSelection.items.length} 项</span>
            {referenceMessage ? (
              <span role="status" className="fl-bw-reference-status" title={referenceMessage}>
                {referenceMessage}
              </span>
            ) : null}
          </>
        }
        dialogs={
          <>
            {incoming && (
              <DropChoice paths={incoming.paths} destination={incoming.target}
                onCopy={() => transferIncoming('copy')} onAlternative={() => transferIncoming('move')}
                onCancel={() => setIncoming(null)} />
            )}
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
              onCreateFolder={createFolder}
              onDeleteItems={handleDeleteItems}
              onRevealPath={handleRevealPath}
              onOpenLocation={handleOpenLocation}
              onNewFileCreated={handleNewFileCreated}
              onOpenInOpposite={
                isDual
                  ? (path) => setWs((prev) => navigatePaneTab(prev, oppositePaneId, path))
                  : undefined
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
          </>
        }
      />
    </div>
  );
}
