import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { fullPath, newTabFolders } from '../logic/tabSettings';
import { toPhysicalScreenPos } from '../../file-tools/nativeMenu';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import PlusIcon from 'kubai-icons-react/line/icons/plus';
import XIcon from 'kubai-icons-react/line/icons/x';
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
import { listFolderGroups, type FolderListingEntry } from '../logic/folderListing';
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
  showHidden: boolean;
  clipboard: FileBrowserClipboardState | null;
  refreshTick: number;
  selectedIds: ReadonlySet<string>;
  renamingItemId: string | null;
  onActivate: () => void;
  onSwitchTab: (tabId: string) => void;
  onAddTab: (path?: string) => void;
  onCloseTab: (tabId: string) => void;
  onNavigate: (path: string) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onGoHistoryIndex: (index: number) => void;
  onRefresh: () => void;
  onUpdateTab: (updater: (tab: BrowserTabState) => BrowserTabState) => void;
  onSelectionChange: (ids: Set<string>, items: FileBrowserItem[], summary: { folders: number; files: number; totalBytes: number }) => void;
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
  showHidden,
  clipboard,
  refreshTick,
  selectedIds,
  renamingItemId,
  onActivate,
  onSwitchTab,
  onAddTab,
  onCloseTab,
  onNavigate,
  onGoBack,
  onGoForward,
  onGoHistoryIndex,
  onRefresh,
  onUpdateTab,
  onSelectionChange,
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
  const listingKey=JSON.stringify([currentPath,folderGrouped,showHidden]);
  const [shownListing,setShownListing]=useState(listingKey);
  if(shownListing!==listingKey){
    setShownListing(listingKey);
    setEntries([]);
  }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<BrowserContextMenuRequest | null>(null);

  const requestId = useRef(0);
  const [total,setTotal]=useState(0);
  const [loadingMore,setLoadingMore]=useState(false);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const loadDirectory = useCallback(async (offset=0) => {
    const id=++requestId.current;
    setLoadingMore(offset>0);
    setLoadingFolders(false);
    if(!offset)setTotal(0);
    if (!currentPath) {
      setLoading(false);
      setEntries([]);
      setError(null);
      return;
    }
    setLoading(offset===0);
    setError(null);
    try {
      if (folderGrouped) {
        setEntries([]);
        setLoadingFolders(true);
        await listFolderGroups(
          currentPath,
          (parentPath, pageOffset) => kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
            parentPath, offset: pageOffset, limit: 500, includeHidden: showHidden,
          }),
          () => id !== requestId.current,
          (batch) => {
            if (id !== requestId.current) return;
            setEntries((prev) => [...prev, ...batch]);
            setLoading(false);
          },
        );
        return;
      }
      const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
        parentPath: currentPath,
        offset,
        limit: 500,
        includeHidden: showHidden,
      });
      if(id!==requestId.current)return;
      setTotal(res.totalCount);
      setEntries(prev=>offset?[...prev,...res.entries]:res.entries);
    } catch (err) {
      if(id!==requestId.current)return;
      setEntries([]);
      setError(err instanceof Error ? err.message : '读取目录失败');
    } finally {
      if(id===requestId.current){setLoading(false);setLoadingMore(false);setLoadingFolders(false); }
    }
  }, [kernel, currentPath, showHidden, folderGrouped]);

  useEffect(() => {
    const id=++requestId.current;
    const timer=window.setTimeout(()=>{if(requestId.current===id)void loadDirectory();},refreshTick ? 16 : 0);
    return () => {window.clearTimeout(timer);requestId.current += 1;};
  }, [loadDirectory, refreshTick]);

  // Auto-refresh on fs watcher changes matching this pane's path
  useEffect(() => {
    if (!currentPath) return;
    const normCurrent = defaultNormalizePath(currentPath);
    const prefix = normCurrent.endsWith('/') ? normCurrent : `${normCurrent}/`;
    const dispose = kernel.ctx.on('fs:items-changed', ({ rootPath, changes, rescanRequired }) => {
      if (rescanRequired) {
        const changedRoot = defaultNormalizePath(rootPath);
        if (normCurrent === changedRoot || normCurrent.startsWith(`${changedRoot}/`)) {
          void loadDirectory();
        }
        return;
      }
      const touchesCurrent = changes.some((change) => {
        const changed = defaultNormalizePath(change.path);
        const slash = changed.lastIndexOf('/');
        const parent = slash > 0 ? changed.slice(0, slash) : '';
        return parent === normCurrent || (folderGrouped && changed.startsWith(prefix));
      });
      if (touchesCurrent) {
        void loadDirectory();
      }
    });
    return () => {
      dispose();
    };
  }, [kernel.ctx, currentPath, loadDirectory, folderGrouped]);

  const items = useMemo(() => entries.map(entryToBrowserItem), [entries]);
  const summary = useMemo(() => {
    let folders = 0;
    let files = 0;
    let totalBytes = 0;
    for (const it of items) {
      if (it.isDir) folders += 1;
      else {
        files += 1;
        totalBytes += it.size;
      }
    }
    return { folders, files, totalBytes };
  }, [items]);

  // Select (and optionally start inline rename) once a newly created or located target appears in this pane.
  useEffect(() => {
    if (!isActive || !pendingSelectPath) return;
    const normTarget = defaultNormalizePath(pendingSelectPath.path);
    const match = items.find((it) => defaultNormalizePath(it.path) === normTarget);
    if (!match) return;
    onSelectionChange(new Set([match.id]), [match], summary);
    if (pendingSelectPath.rename) {
      onRenamingChange(match.id);
    }
    onPendingSelectConsumed?.();
  }, [isActive, pendingSelectPath, items, summary, onSelectionChange, onRenamingChange, onPendingSelectConsumed]);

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

  return (
    <section
      className={isActive ? 'fl-bw-pane is-active' : 'fl-bw-pane'}
      data-testid={`bw-pane-${paneId}`}
      onMouseDown={onActivate}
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
              className={isTabActive ? 'fl-bw-tab is-active' : 'fl-bw-tab'}
              title={tab.path || '新建标签'}
              onClick={() => {
                onActivate();
                onSwitchTab(tab.id);
              }}
              onAuxClick={(e) => {
                if (e.button === 1 && paneState.tabs.length > 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
            >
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

      <div className="fl-bw-pane-body">
        <FileBrowserView
          items={items}
          ctx={kernel.ctx}
          bridge={kernel.bridge}
          loading={loading}
          error={error}
          emptyTitle={currentPath ? '此文件夹为空' : '尚未选择目录'}
          emptyDescription={currentPath ? undefined : '从左侧选择驱动器、收藏夹，或在地址栏输入路径'}
          navigation={{
            completePath,
            trailingSlot: loadingFolders && folderGrouped ? <span>正在读取子文件夹…</span> : entries.length<total ? <button type="button" className="fl-bw-btn" disabled={loadingMore} onClick={()=>void loadDirectory(entries.length)}>加载更多 {entries.length}/{total}</button> : undefined,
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
          onSelectionChange={(ids, picked) => onSelectionChange(ids, picked, summary)}
          clipboard={clipboard}
          renamingItemId={renamingItemId}
          onRenamingItemIdChange={onRenamingChange}
          onRenameItem={onRenameItem}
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
        onDeleteItems={onDeleteItems}
        onRevealPath={onRevealPath}
        onOpenLocation={onOpenLocation}
        onNewFileCreated={onNewFileCreated}
        onOpenInOpposite={onOpenInOpposite}
        onTransferToOpposite={onTransferToOpposite}
        onPromoteToProject={onPromoteToProject}
      />
    </section>
  );
});
