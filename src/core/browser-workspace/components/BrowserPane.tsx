import { acquireDirectoryWatch, pathInWatch, watchRescanTouches } from '../../services/directoryWatch';
import { applyIncrementalFolderChanges, parentFsPath } from '../logic/folderIncremental';
import { FolderIcon, ArrowRightIcon, Columns2Icon, CopyIcon, MoreHorizontalIcon, PlusIcon, XIcon, NetworkIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { fullPath, newTabFolders } from '../logic/tabSettings';
import { toPhysicalScreenPos } from '../../file-tools/nativeMenu';
import { Operations } from '../../file-tools/useFileOperations';
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { ArchiveEntry } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  FileBrowserView,
  canNavigateBack,
  canNavigateForward,
  defaultNormalizePath,
  getFileExtension,
  getPathLeaf,
  mediaCategoryOf,
  type BreadcrumbSegment,
  type FileBrowserClipboardState,
  type FileBrowserItem,
} from '../../file-browser';
import type { FrontendKernel } from '../../kernel/kernel';
import { getParentPath, splitPathBreadcrumbs } from '../../shell/projectStore';
import type { BrowserPaneState, BrowserTabState, PaneId } from '../types';
import { getActiveTab } from '../logic/store';
import { listFolderGroups, summarizeListing, type FolderListingEntry, type FolderSummary } from '../logic/folderListing';
import {
  BrowserContextMenu,
  type BrowserContextMenuRequest,
} from './BrowserContextMenu';

export interface BrowserPaneProps {
  kernel: FrontendKernel;
  paneId: PaneId;
  paneState: BrowserPaneState;
  isActive: boolean;
  isDualMode: boolean;
  compactHeader?: boolean;
  searchPortal?: ReactNode;
  addressProjectAction?: ReactNode;
  showHidden: boolean;
  clipboard: FileBrowserClipboardState | null;
  refreshTick: number;
  selectedIds: ReadonlySet<string>;
  renamingItemId: string | null;
  onActivate: () => void;
  onSwitchTab: (tabId: string) => void;
  onAddTab: (path?: string) => void;
  onCloseTab: (tabId: string) => void;
  onDuplicateTab?: (tabId: string) => void;
  onCloseOtherTabs?: (tabId: string) => void;
  onCloseTabsToRight?: (tabId: string) => void;
  onReorderTab?: (fromTabId: string, toTabId: string) => void;
  onUndo?: () => void;
  onBatchRename?: (items: FileBrowserItem[]) => void;
  onNavigate: (path: string) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onGoHistoryIndex: (index: number) => void;
  onRefresh: () => void;
  onUpdateTab: (updater: (tab: BrowserTabState) => BrowserTabState) => void;
  onSelectionChange: (ids: Set<string>, items: FileBrowserItem[]) => void;
  onSummaryChange?: (summary: FolderSummary) => void;
  onRenamingChange: (id: string | null) => void;
  onRenameItem: (item: FileBrowserItem, newName: string) => Promise<void>;
  onDeleteItems: (items: FileBrowserItem[], permanent: boolean) => void;
  onCopyItems: (items: FileBrowserItem[]) => void;
  onCutItems: (items: FileBrowserItem[]) => void;
  onPaste: (targetDir: string) => void;
  onDropPaths: (sourcePaths: string[], targetDir: string, mode: 'copy' | 'move') => void;
  onCreateFolder: (targetDir: string) => void;
  onQuickLook: (item: FileBrowserItem) => void;
  onOpenItem: (item: FileBrowserItem) => void;
  onOpenInOpposite?: (path: string) => void;
  onTransferToOpposite?: (items: FileBrowserItem[], mode: 'copy' | 'move') => void;
  onPromoteToProject?: (path: string) => void;
  onRevealPath: (path: string) => void;
  onCopyPaths?: (items: FileBrowserItem[], quoted: boolean, fallbackPath?: string) => void;
  onShowProperties?: (items: FileBrowserItem[], currentPath: string) => void;
  onOpenLocation?: (targetPath: string) => void;
  onNewFileCreated?: (filePath: string) => void;
  pendingSelectPath?: { path: string; rename?: boolean } | null;
  onPendingSelectConsumed?: () => void;
}

function entryToBrowserItem(entry: FolderListingEntry): FileBrowserItem {
  const isDir = entry.kind === 'folder';
  return {
    id: entry.path,
    name: entry.name,
    path: entry.path,
    isDir,
    size: isDir ? 0 : entry.size,
    mtimeMs: entry.mtimeMs,
    ext: isDir ? '' : getFileExtension(entry.name),
    category: isDir ? 'folder' : mediaCategoryOf(entry.name),
    hidden: entry.name.startsWith('.'),
    folderDisplayPath: entry.folderDisplayPath,
    raw: entry,
  };
}

export const BrowserPane = memo(function BrowserPane({
  kernel,
  paneId,
  paneState,
  isActive,
  isDualMode,
  compactHeader = false,
  searchPortal,
  addressProjectAction,
  showHidden,
  clipboard,
  refreshTick,
  selectedIds,
  renamingItemId,
  onActivate,
  onSwitchTab,
  onAddTab,
  onCloseTab,
  onDuplicateTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onReorderTab,
  onUndo,
  onBatchRename,
  onNavigate,
  onGoBack,
  onGoForward,
  onGoHistoryIndex,
  onRefresh,
  onUpdateTab,
  onSelectionChange,
  onSummaryChange,
  onRenamingChange,
  onRenameItem,
  onDeleteItems,
  onCopyItems,
  onCutItems,
  onPaste,
  onDropPaths,
  onCreateFolder,
  onQuickLook,
  onOpenItem,
  onOpenInOpposite,
  onTransferToOpposite,
  onPromoteToProject,
  onRevealPath,
  onCopyPaths,
  onShowProperties,
  onOpenLocation,
  onNewFileCreated,
  pendingSelectPath,
  onPendingSelectConsumed,
}: BrowserPaneProps) {
  const [showFullPath] = fullPath.useValue();
  const [openInTab] = newTabFolders.useValue();
  const openFolder = openInTab ? onAddTab : onNavigate;
  const activeTab = getActiveTab(paneState);
  const currentPath = String(activeTab.path ?? "");
  const folderGrouped = activeTab.groupBy === 'folder';

  const completePath = useCallback(async (query:string) => {
    if(!kernel.bridge.isTauri?.())return [];
    return (await kernel.bridge.invoke(IPC_COMMANDS.FS_TOOLS,{op:'complete',query,hidden:showHidden})).paths ?? [];
  },[kernel.bridge,showHidden]);
  const [entries, setEntries] = useState<FolderListingEntry[]>([]);
  const [recursiveSearch, setRecursiveSearch] = useState(false);
  const [recursiveEntries, setRecursiveEntries] = useState<FolderListingEntry[] | null>(null);
  const [recursiveLoading, setRecursiveLoading] = useState(false);
  const listingKey=JSON.stringify([currentPath,folderGrouped,showHidden]);
  const [shownListing,setShownListing]=useState(listingKey);
  if(shownListing!==listingKey){
    setShownListing(listingKey);
    setEntries([]);
    setRecursiveEntries(null);
    setRecursiveSearch(false);
  }
  const [searchRevision, setSearchRevision] = useState(0);
  const activeQuery = activeTab.query.trim();
  const isRecursiveActive = recursiveSearch && Boolean(activeQuery) && Boolean(currentPath);
  useEffect(() => {
    if (!isRecursiveActive) {
      setRecursiveEntries(null);
      setRecursiveLoading(false);
      return;
    }
    let alive = true;
    setRecursiveLoading(true);
    const timer = window.setTimeout(() => {
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_WINDOWS_SEARCH, {
          rootPath: currentPath,
          query: activeQuery,
          limit: 200,
        })
        .then((res) => {
          if (alive) setRecursiveEntries(res.entries);
        })
        .catch(() => {
          if (alive) setRecursiveEntries([]);
        })
        .finally(() => {
          if (alive) setRecursiveLoading(false);
        });
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [isRecursiveActive, activeQuery, currentPath, kernel.bridge, searchRevision]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<BrowserContextMenuRequest | null>(null);
  const fileOps = useContext(Operations);
  const createFile = fileOps?.createFile;
  const handleZipItems = fileOps?.handleZipItems;
  const handleUnzipItem = fileOps?.handleUnzipItem;
  const handleOpenTerminal = fileOps?.handleOpenTerminal;
  const handleGroupIntoFolder = fileOps?.handleGroupIntoFolder;
  const handleUnwrapFolder = fileOps?.handleUnwrapFolder;
  const [archivePreview, setArchivePreview] = useState<{
    name: string;
    path: string;
    entries: ArchiveEntry[];
    loading: boolean;
    error?: string;
  } | null>(null);
  const openArchivePreview = useCallback(
    (item: FileBrowserItem) => {
      setArchivePreview({ name: item.name, path: item.path, entries: [], loading: true });
      void kernel.bridge
        .invoke(IPC_COMMANDS.ARCHIVE_LIST_ENTRIES, { archivePath: item.path, imagesOnly: false })
        .then((res) => {
          setArchivePreview({ name: item.name, path: item.path, entries: res.entries, loading: false });
        })
        .catch((err) => {
          setArchivePreview({
            name: item.name,
            path: item.path,
            entries: [],
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    },
    [kernel.bridge],
  );
  const [tabMenu, setTabMenu] = useState<{ tabId: string; path: string; x: number; y: number } | null>(null);
  const draggingTabRef = useRef<string | null>(null);

  const requestId = useRef(0);
  const [total,setTotal]=useState(0);
  const [loadingMore,setLoadingMore]=useState(false);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const loaded = useRef({ entries, total, listingKey });
  useEffect(() => { loaded.current = { entries, total, listingKey }; }, [entries, total, listingKey]);
  const pendingLoad = useRef(false);
  const loadDirectory = useCallback(async (offset=0, background=false) => {
    const id=++requestId.current;
    pendingLoad.current = true;
    if (!background) setLoadingMore(offset>0);
    setLoadingFolders(false);
    if(!offset && !background)setTotal(0);
    if (!currentPath) {
      pendingLoad.current = false;
      setLoading(false);
      setEntries([]);
      setError(null);
      return;
    }
    if (!background) setLoading(offset===0);
    setError(null);
    try {
      if (folderGrouped) {
        if (!background) { setEntries([]); setLoadingFolders(true); }
        const result = await listFolderGroups(
          currentPath,
          (parentPath, pageOffset) => kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
            parentPath, offset: pageOffset, limit: 500, includeHidden: showHidden,
          }),
          () => id !== requestId.current,
          (batch) => {
            if (id !== requestId.current || background) return;
            setEntries((prev) => [...prev, ...batch]);
            setLoading(false);
          },
        );
        if (id === requestId.current) { if (background) setEntries(result); setTotal(result.length); }
        return;
      }
      const keep = background ? Math.max(500, loaded.current.entries.length) : 0;
      let cursor = offset;
      const result: FolderListingEntry[] = [];
      let count: number;
      do {
        const page = await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
          parentPath: currentPath, offset: cursor, limit: 500, includeHidden: showHidden,
        });
        if (id !== requestId.current) return;
        result.push(...page.entries);
        cursor += page.entries.length;
        count = page.totalCount;
        if (!page.entries.length) break;
      } while (cursor < keep && cursor < count);
      setTotal(count);
      setEntries(prev => offset ? [...prev, ...result] : result);
    } catch (err) {
      if(id!==requestId.current)return;
      if (!background) setEntries([]);
      setError(err instanceof Error ? err.message : '读取目录失败');
    } finally {
      if(id===requestId.current){pendingLoad.current = false;setLoading(false);setLoadingMore(false);setLoadingFolders(false); }
    }
  }, [kernel, currentPath, showHidden, folderGrouped]);

  useEffect(() => {
    const id=++requestId.current;
    const timer=window.setTimeout(()=>{if(requestId.current===id)void loadDirectory();},refreshTick ? 16 : 0);
    return () => {window.clearTimeout(timer);requestId.current += 1;};
  }, [loadDirectory, refreshTick]);

  // Register for the visible path even without an active project. Selection and
  // viewport survive a disk change; never clear a populated pane to request page 1.
  useEffect(() => {
    if (!currentPath) return;
    const recursive = folderGrouped || isRecursiveActive;
    const norm = defaultNormalizePath(currentPath);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reconcile = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { void loadDirectory(0, true); }, 80);
    };
    const dispose = kernel.ctx.on('fs:items-changed', ({ rootPath, changes, rescanRequired }) => {
      if (rescanRequired) {
        if (watchRescanTouches(currentPath, rootPath, recursive)) {
          reconcile();
          if (isRecursiveActive) setSearchRevision(n => n + 1);
        }
        return;
      }
      if (!changes.some(c => parentFsPath(c.path) === norm || (recursive && pathInWatch(c.path, currentPath)))) return;
      if (isRecursiveActive) setSearchRevision(n => n + 1);
      const live = loaded.current;
      if (pendingLoad.current || live.listingKey !== listingKey) { reconcile(); return; }
      const result = applyIncrementalFolderChanges({ ...live, totalCount: live.total, recursiveCount: live.total }, currentPath, folderGrouped, changes);
      if (result.changed) {
        loaded.current = { ...live, entries: result.entries, total: result.totalCount };
        setEntries(result.entries);
        setTotal(result.totalCount);
      }
      if (result.needsSilentReload) reconcile();
    });
    const release = acquireDirectoryWatch(kernel.bridge, currentPath, recursive);
    return () => { clearTimeout(timer); dispose(); release(); };
  }, [kernel.ctx, kernel.bridge, currentPath, loadDirectory, folderGrouped, isRecursiveActive, listingKey]);

  const effectiveEntries = isRecursiveActive ? (recursiveEntries ?? []) : entries;
  const items = useMemo(() => effectiveEntries.map(entryToBrowserItem), [effectiveEntries]);
  useEffect(() => {
    onSummaryChange?.(summarizeListing(entries));
  }, [entries, onSummaryChange]);

  // Select (and optionally start inline rename) once a newly created or located target appears in this pane.
  useEffect(() => {
    if (!isActive || !pendingSelectPath) return;
    const normTarget = defaultNormalizePath(pendingSelectPath.path);
    const match = items.find((it) => defaultNormalizePath(it.path) === normTarget);
    if (!match) return;
    onSelectionChange(new Set([match.id]), [match]);
    if (pendingSelectPath.rename) {
      onRenamingChange(match.id);
    }
    onPendingSelectConsumed?.();
  }, [isActive, pendingSelectPath, items, onSelectionChange, onRenamingChange, onPendingSelectConsumed]);

  const breadcrumbs = useMemo<BreadcrumbSegment[]>(
    () => (currentPath ? splitPathBreadcrumbs(currentPath) : []),
    [currentPath],
  );
  const canGoUp = currentPath ? getParentPath(currentPath) !== null : false;

  const listSubfolders = useCallback(
    async (segPath: string): Promise<BreadcrumbSegment[]> => {
      const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
        parentPath: segPath,
        offset: 0,
        limit: 120,
        includeHidden: false,
      });
      return res.entries
        .filter((e) => e.kind === 'folder')
        .map((e) => ({ label: e.name, path: e.path }));
    },
    [kernel.bridge],
  );

  const openMenu = (item: FileBrowserItem | null, event: MouseEvent<HTMLElement>) => {
    onActivate();
    const targetItems = item
      ? selectedIds.has(item.id) && selectedIds.size > 1
        ? items.filter((it) => selectedIds.has(it.id))
        : [item]
      : [];
    const targetKind = targetItems.length > 0 ? 'items' : 'background';
    const { screenX, screenY } = toPhysicalScreenPos(event);
    const nextRequest: BrowserContextMenuRequest = {
      classic: event.shiftKey,
      x: event.clientX,
      y: event.clientY,
      screenX,
      screenY,
      targetKind,
      items: targetItems,
      currentPath,
    };

    setMenu(nextRequest);
  };

  const pageLabel = `加载更多 ${entries.length}/${total}`;
  const pagination = loadingFolders && folderGrouped
    ? <span role="status" title="正在读取子文件夹…">{compactHeader ? '…' : '正在读取子文件夹…'}</span>
    : entries.length < total
      ? <button type="button" className="fl-bw-btn" disabled={loadingMore}
          aria-label={pageLabel} title={pageLabel} onClick={() => void loadDirectory(entries.length)}>
          <MoreHorizontalIcon size={15} aria-hidden="true" />{!compactHeader && pageLabel}
        </button>
      : null;

  return (
    <section
      className={isActive ? 'fl-bw-pane is-active' : 'fl-bw-pane'}
      data-testid={`bw-pane-${paneId}`}
      onMouseDown={onActivate}
      onFocusCapture={onActivate}
    >
      <div className="fl-bw-pane-tabs" role="tablist" aria-label={`${paneId === 'left' ? '左栏' : '右栏'}标签`}>
        {paneState.tabs.map((tab) => {
          const isTabActive = tab.id === paneState.activeTabId;
          const label = tab.path ? (showFullPath ? tab.path : getPathLeaf(tab.path)) : '新建标签';
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isTabActive}
              data-drop-dir={tab.path || undefined}
              data-drop-tab-id={tab.id}
              draggable={Boolean(onReorderTab) && paneState.tabs.length > 1}
              className={isTabActive ? 'fl-bw-tab is-active' : 'fl-bw-tab'}
              title={tab.path || '新建标签'}
              onDragStart={(e) => {
                draggingTabRef.current = tab.id;
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-filelane-tab-id', tab.id);
              }}
              onDragOver={(e) => {
                if (draggingTabRef.current && draggingTabRef.current !== tab.id) {
                  e.preventDefault();
                }
              }}
              onDrop={(e) => {
                const fromId = draggingTabRef.current || e.dataTransfer.getData('application/x-filelane-tab-id');
                draggingTabRef.current = null;
                if (fromId && fromId !== tab.id) {
                  e.preventDefault();
                  onReorderTab?.(fromId, tab.id);
                }
              }}
              onDragEnd={() => {
                draggingTabRef.current = null;
              }}
              onClick={() => {
                onActivate();
                onSwitchTab(tab.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onActivate();
                setTabMenu({ tabId: tab.id, path: tab.path, x: e.clientX, y: e.clientY });
              }}
              onAuxClick={(e) => {
                if (e.button === 1 && paneState.tabs.length > 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
            >
              <FolderIcon size={14} aria-hidden="true" />
              {tab.path ? <MiddleEllipsis className="truncate" text={label} title={tab.path}/> : <span className="truncate">{label}</span>}
              {paneState.tabs.length > 1 ? (
                <button
                  type="button"
                  className="fl-bw-tab-close"
                  aria-label={`关闭 ${label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                >
                  <XIcon size={10} />
                </button>
              ) : null}
            </div>
          );
        })}
        <button
          type="button"
          className="fl-bw-tab-add"
          title="新建标签页"
          aria-label="新建标签页"
          onClick={() => {
            onActivate();
            onAddTab(currentPath);
          }}
        >
          <PlusIcon size={12} />
        </button>
      </div>

      <div className="fl-bw-pane-body" data-drop-pick-dir={!currentPath ? paneId : undefined}>
        <FileBrowserView
          items={items}
          ctx={kernel.ctx}
          headerSlot={searchPortal}
          bridge={kernel.bridge}
          loading={loading || (isRecursiveActive && recursiveLoading)}
          error={error}
          disableInternalQueryFilter={isRecursiveActive}
          showSearchInput={!compactHeader}
          toolbarInAddressBar={compactHeader}
          toolbarTrailingSlot={<>
            <button
              type="button"
              className="fl-bw-btn"
              aria-pressed={recursiveSearch}
              aria-label={recursiveSearch ? '含子目录' : '当前层'}
              title={recursiveSearch ? '搜索范围：含子目录，点击切换为当前层' : '搜索范围：当前层，点击包含子目录'}
              onClick={() => setRecursiveSearch((prev) => !prev)}
            >
              <NetworkIcon size={15} aria-hidden="true" />{!compactHeader && (recursiveSearch ? '含子目录' : '当前层')}
            </button>
            {compactHeader && pagination}
          </>}
          emptyTitle={currentPath ? '此文件夹为空' : '尚未选择目录'}
          emptyDescription={currentPath ? undefined : '从左侧选择驱动器、收藏夹，或在地址栏输入路径'}
          navigation={{
            completePath,
            trailingSlot: <>{addressProjectAction}{!compactHeader && pagination}</>,
            currentPath,
            breadcrumbs,
            canGoBack: canNavigateBack(activeTab.history),
            canGoForward: canNavigateForward(activeTab.history),
            canGoUp,
            historyEntries: activeTab.history.entries,
            historyIndex: activeTab.history.index,
            placeholder: '输入文件夹路径后按回车…',
            onGoBack,
            onGoForward,
            onGoUp: () => {
              const parent = currentPath ? getParentPath(currentPath) : null;
              if (parent) onNavigate(parent);
            },
            onRefresh,
            onNavigate,
            onSelectHistoryIndex: onGoHistoryIndex,
            onListSubfolders: listSubfolders,
            onCopyPath: (path) => {
              void navigator.clipboard?.writeText(path);
              kernel.ui.pushToast('已复制路径', 'info', 1200);
            },
          }}
          viewMode={activeTab.viewMode}
          onViewModeChange={(viewMode) => onUpdateTab((t) => ({ ...t, viewMode }))}
          sortBy={activeTab.sortBy}
          onSortByChange={(sortBy) => onUpdateTab((t) => ({ ...t, sortBy }))}
          sortDir={activeTab.sortDir}
          onSortDirChange={(sortDir) => onUpdateTab((t) => ({ ...t, sortDir }))}
          groupBy={activeTab.groupBy}
          onGroupByChange={(groupBy) => onUpdateTab((t) => ({ ...t, groupBy }))}
          availableGroups={['none', 'folder', 'type', 'time', 'name']}
          query={activeTab.query}
          onQueryChange={(query) => onUpdateTab((t) => ({ ...t, query }))}
          zoom={activeTab.zoom}
          onZoomChange={(zoom) => onUpdateTab((t) => ({ ...t, zoom }))}
          marqueeEnabled
          blankDoubleClickUp
          selectedIds={selectedIds}
          onSelectionChange={onSelectionChange}
          clipboard={clipboard}
          renamingItemId={renamingItemId}
          onRenamingItemIdChange={onRenamingChange}
          onRenameItem={onRenameItem}
          onBatchRename={onBatchRename}
          onUndo={onUndo}
          onOpenFolderInNewTab={(path) => onAddTab(path)}
          onOpenFolder={(item) => openFolder(item.path)}
          onOpenItem={onOpenItem}
          onQuickLook={onQuickLook}
          systemQuickLook
          onDeleteItems={onDeleteItems}
          onCopyItems={onCopyItems}
          onCutItems={onCutItems}
          onPaste={() => {
            if (currentPath) onPaste(currentPath);
          }}
          onCreateFolder={() => {
            if (currentPath) onCreateFolder(currentPath);
          }}
          onCopyPaths={
            onCopyPaths
              ? (picked, quoted) => onCopyPaths(picked, quoted, currentPath)
              : undefined
          }
          onShowProperties={
            onShowProperties
              ? (picked) => onShowProperties(picked, currentPath)
              : undefined
          }
          onDropPaths={(sourcePaths, targetDir, mode) => {
            const dest = targetDir || currentPath;
            if (dest) onDropPaths(sourcePaths, dest, mode);
          }}
          onItemContextMenu={openMenu}
          onBackgroundContextMenu={(e) => openMenu(null, e)}
          onLoadMore={() => {
            if (!isRecursiveActive && entries.length < total && !loadingMore) {
              void loadDirectory(entries.length);
            }
          }}
          resetKey={activeTab.id+'|'+currentPath}
          showStatusBar={true}
        />
      </div>

      <BrowserContextMenu
        kernel={kernel}
        request={menu}
        isDualMode={isDualMode}
        clipboard={clipboard}
        onClose={() => setMenu(null)}
        onRefresh={onRefresh}
        onNavigate={openFolder}
        onAddTab={(path) => onAddTab(path)}
        onOpenItem={onOpenItem}
        onQuickLook={onQuickLook}
        onRenameStart={(item) => onRenamingChange(item.id)}
        onCopyItems={onCopyItems}
        onCutItems={onCutItems}
        onPaste={onPaste}
        onCreateFolder={onCreateFolder}
        onCreateFile={createFile}
        onZipItems={handleZipItems ? (list) => void handleZipItems(list) : undefined}
        onUnzipItem={handleUnzipItem ? (item) => void handleUnzipItem(item) : undefined}
        onOpenTerminal={handleOpenTerminal ? (dir) => void handleOpenTerminal(dir) : undefined}
        onGroupIntoFolder={
          handleGroupIntoFolder ? (list, dir) => void handleGroupIntoFolder(list, dir) : undefined
        }
        onUnwrapFolder={handleUnwrapFolder ? (item) => void handleUnwrapFolder(item) : undefined}
        onBrowseArchive={openArchivePreview}
        onDeleteItems={onDeleteItems}
        onRevealPath={onRevealPath}
        onOpenLocation={onOpenLocation}
        onNewFileCreated={onNewFileCreated}
        onOpenInOpposite={onOpenInOpposite}
        onTransferToOpposite={onTransferToOpposite}
        onPromoteToProject={onPromoteToProject}
      />
      {archivePreview && (
        <div
          className="fl-bw-modal-backdrop"
          onClick={() => setArchivePreview(null)}
        >
          <div
            className="fl-bw-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`压缩包内容：${archivePreview.name}`}
            style={{ width: 'min(560px, 90vw)', maxHeight: '72vh', display: 'flex', flexDirection: 'column' }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setArchivePreview(null);
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <strong>{archivePreview.name}</strong>
              <button type="button" className="fl-bw-btn" onClick={() => setArchivePreview(null)}>
                <XIcon size={14} aria-hidden="true" /> 关闭
              </button>
            </div>
            <div style={{ overflow: 'auto', flex: '1 1 auto', fontSize: 12 }}>
              {archivePreview.loading ? (
                <p>正在读取压缩包目录…</p>
              ) : archivePreview.error ? (
                <p>{archivePreview.error}</p>
              ) : archivePreview.entries.length === 0 ? (
                <p>压缩包为空</p>
              ) : (
                archivePreview.entries.map((entry, idx) => (
                  <div
                    key={`${entry.entryPath}-${idx}`}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '4px 6px',
                      borderBottom: '1px solid var(--border, rgba(128,128,128,0.12))',
                    }}
                  >
                    <span className="truncate" title={entry.entryPath}>
                      {entry.entryPath}
                    </span>
                    <small style={{ flexShrink: 0, opacity: 0.7 }}>{entry.size} B</small>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {tabMenu && (
        <div
          className="fl-context-menu"
          role="menu"
          aria-label="标签页菜单"
          style={{ position: 'fixed', left: tabMenu.x, top: tabMenu.y, zIndex: 1200 }}
          onMouseLeave={() => setTabMenu(null)}
        >
          <button
            type="button"
            role="menuitem"
            className="fl-context-menu-item"
            onClick={() => {
              onDuplicateTab?.(tabMenu.tabId);
              setTabMenu(null);
            }}
          >
            <CopyIcon size={14} aria-hidden="true" /> 复制标签页
          </button>
          {isDualMode && onOpenInOpposite && tabMenu.path && (
            <button
              type="button"
              role="menuitem"
              className="fl-context-menu-item"
              onClick={() => {
                onOpenInOpposite(tabMenu.path);
                setTabMenu(null);
              }}
            >
              <Columns2Icon size={14} aria-hidden="true" /> 在对侧栏打开
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="fl-context-menu-item"
            disabled={paneState.tabs.length <= 1}
            onClick={() => {
              onCloseOtherTabs?.(tabMenu.tabId);
              setTabMenu(null);
            }}
          >
            <XIcon size={14} aria-hidden="true" /> 关闭其他标签页
          </button>
          <button
            type="button"
            role="menuitem"
            className="fl-context-menu-item"
            onClick={() => {
              onCloseTabsToRight?.(tabMenu.tabId);
              setTabMenu(null);
            }}
          >
            <ArrowRightIcon size={14} aria-hidden="true" /> 关闭右侧标签页
          </button>
          <button
            type="button"
            role="menuitem"
            className="fl-context-menu-item"
            disabled={paneState.tabs.length <= 1}
            onClick={() => {
              onCloseTab(tabMenu.tabId);
              setTabMenu(null);
            }}
          >
            <XIcon size={14} aria-hidden="true" /> 关闭标签页
          </button>
        </div>
      )}
    </section>
  );
});
