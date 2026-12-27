import { memo, useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import PlusIcon from 'kubai-icons-react/line/icons/plus';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { IndexedEntrySummary } from '@shared/domain';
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

export interface PaneContextMenuState {
  x: number;
  y: number;
  item: FileBrowserItem | null;
}

export interface BrowserPaneProps {
  kernel: FrontendKernel;
  paneId: PaneId;
  paneState: BrowserPaneState;
  isActive: boolean;
  isDualMode: boolean;
  showHidden: boolean;
  isFavorite: (path: string) => boolean;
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
  onToggleFavorite: (path: string) => void;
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
}

function entryToBrowserItem(entry: IndexedEntrySummary): FileBrowserItem {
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
  isFavorite,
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
  onToggleFavorite,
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
}: BrowserPaneProps) {
  const activeTab = getActiveTab(paneState);
  const currentPath = activeTab.path;

  const [entries, setEntries] = useState<IndexedEntrySummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<PaneContextMenuState | null>(null);

  const loadDirectory = useCallback(async () => {
    if (!currentPath) {
      setEntries([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
        parentPath: currentPath,
        offset: 0,
        limit: 1000,
        includeHidden: showHidden,
      });
      setEntries(res.entries);
    } catch (err) {
      setEntries([]);
      setError(err instanceof Error ? err.message : '读取目录失败');
    } finally {
      setLoading(false);
    }
  }, [kernel.bridge, currentPath, showHidden]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory, refreshTick]);

  // Auto-refresh on fs watcher changes matching this pane's path
  useEffect(() => {
    if (!currentPath) return;
    const normCurrent = defaultNormalizePath(currentPath);
    const dispose = kernel.ctx.on('fs:items-changed', ({ rootPath }) => {
      if (defaultNormalizePath(rootPath) === normCurrent) {
        void loadDirectory();
      }
    });
    return () => {
      dispose();
    };
  }, [kernel.ctx, currentPath, loadDirectory]);

  // Close context menu on outside click / escape
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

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

  const breadcrumbs = useMemo<BreadcrumbSegment[]>(
    () => (currentPath ? splitPathBreadcrumbs(currentPath) : []),
    [currentPath],
  );
  const canGoUp = currentPath ? getParentPath(currentPath) !== null : false;
  const favActive = currentPath ? isFavorite(currentPath) : false;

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
    setMenu({
      x: Math.min(event.clientX, window.innerWidth - 220),
      y: Math.min(event.clientY, window.innerHeight - 320),
      item,
    });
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
          const label = tab.path ? getPathLeaf(tab.path) : '新建标签';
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
              <span className="truncate">{label}</span>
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
            trailingSlot: currentPath ? (
              <button
                type="button"
                className={favActive ? 'fl-fb-icon-btn is-fav' : 'fl-fb-icon-btn'}
                title={favActive ? '取消收藏' : '收藏当前文件夹'}
                aria-label={favActive ? '取消收藏' : '收藏当前文件夹'}
                onClick={() => onToggleFavorite(currentPath)}
              >
                {favActive ? '★' : '☆'}
              </button>
            ) : null,
          }}
          viewMode={activeTab.viewMode}
          onViewModeChange={(viewMode) => onUpdateTab((t) => ({ ...t, viewMode }))}
          sortBy={activeTab.sortBy}
          onSortByChange={(sortBy) => onUpdateTab((t) => ({ ...t, sortBy }))}
          sortDir={activeTab.sortDir}
          onSortDirChange={(sortDir) => onUpdateTab((t) => ({ ...t, sortDir }))}
          groupBy={activeTab.groupBy}
          onGroupByChange={(groupBy) => onUpdateTab((t) => ({ ...t, groupBy }))}
          availableGroups={['none', 'type', 'time', 'name']}
          query={activeTab.query}
          onQueryChange={(query) => onUpdateTab((t) => ({ ...t, query }))}
          zoom={activeTab.zoom}
          onZoomChange={(zoom) => onUpdateTab((t) => ({ ...t, zoom }))}
          selectedIds={selectedIds}
          onSelectionChange={(ids, picked) => onSelectionChange(ids, picked, summary)}
          clipboard={clipboard}
          renamingItemId={renamingItemId}
          onRenamingItemIdChange={onRenamingChange}
          onRenameItem={onRenameItem}
          onOpenFolder={(item) => onNavigate(item.path)}
          onOpenItem={onOpenItem}
          onQuickLook={onQuickLook}
          onDeleteItems={onDeleteItems}
          onCopyItems={onCopyItems}
          onCutItems={onCutItems}
          onPaste={() => {
            if (currentPath) onPaste(currentPath);
          }}
          onCreateFolder={() => {
            if (currentPath) onCreateFolder(currentPath);
          }}
          onDropPaths={(sourcePaths, targetDir, mode) => {
            const dest = targetDir || currentPath;
            if (dest) onDropPaths(sourcePaths, dest, mode);
          }}
          onItemContextMenu={openMenu}
          onBackgroundContextMenu={(e) => openMenu(null, e)}
          resetKey={currentPath}
          showStatusBar={true}
        />
      </div>

      {menu ? (
        <div
          className="fl-bw-context-menu"
          style={{ left: menu.x, top: menu.y }}
          role="menu"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {menu.item ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = menu.item!;
                  setMenu(null);
                  if (target.isDir) onNavigate(target.path);
                  else onOpenItem(target);
                }}
              >
                {menu.item.isDir ? '打开文件夹' : '默认程序打开'}
              </button>
              {!menu.item.isDir ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = menu.item!;
                    setMenu(null);
                    onQuickLook(target);
                  }}
                >
                  快速预览 (Space)
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const target = menu.item!;
                      setMenu(null);
                      onAddTab(target.path);
                    }}
                  >
                    在新标签页打开
                  </button>
                  {isDualMode && onOpenInOpposite ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const target = menu.item!;
                        setMenu(null);
                        onOpenInOpposite(target.path);
                      }}
                    >
                      在对侧栏打开
                    </button>
                  ) : null}
                </>
              )}
              <hr />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = menu.item!;
                  setMenu(null);
                  onCopyItems([target]);
                }}
              >
                复制 (Ctrl+C)
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = menu.item!;
                  setMenu(null);
                  onCutItems([target]);
                }}
              >
                剪切 (Ctrl+X)
              </button>
              {isDualMode && onTransferToOpposite ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const target = menu.item!;
                      setMenu(null);
                      onTransferToOpposite([target], 'copy');
                    }}
                  >
                    复制到对侧栏
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      const target = menu.item!;
                      setMenu(null);
                      onTransferToOpposite([target], 'move');
                    }}
                  >
                    移动到对侧栏
                  </button>
                </>
              ) : null}
              <hr />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = menu.item!;
                  setMenu(null);
                  onRenamingChange(target.id);
                }}
              >
                重命名 (F2)
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = menu.item!;
                  setMenu(null);
                  void navigator.clipboard?.writeText(target.path);
                  kernel.ui.pushToast('已复制路径', 'info', 1200);
                }}
              >
                复制路径
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = menu.item!;
                  setMenu(null);
                  onRevealPath(target.path);
                }}
              >
                在资源管理器中显示
              </button>
              {menu.item.isDir && onPromoteToProject ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = menu.item!;
                    setMenu(null);
                    onPromoteToProject(target.path);
                  }}
                >
                  设为项目
                </button>
              ) : null}
              <hr />
              <button
                type="button"
                role="menuitem"
                className="is-danger"
                onClick={() => {
                  const target = menu.item!;
                  setMenu(null);
                  onDeleteItems([target], false);
                }}
              >
                删除 (回收站)
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                disabled={!currentPath}
                onClick={() => {
                  setMenu(null);
                  if (currentPath) onCreateFolder(currentPath);
                }}
              >
                新建文件夹 (Ctrl+Shift+N)
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!clipboard || clipboard.paths.length === 0 || !currentPath}
                onClick={() => {
                  setMenu(null);
                  if (currentPath) onPaste(currentPath);
                }}
              >
                粘贴 (Ctrl+V)
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  onRefresh();
                }}
              >
                刷新 (F5)
              </button>
              {currentPath ? (
                <>
                  <hr />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenu(null);
                      onRevealPath(currentPath);
                    }}
                  >
                    在资源管理器中打开
                  </button>
                  {onPromoteToProject ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenu(null);
                        onPromoteToProject(currentPath);
                      }}
                    >
                      将当前目录设为项目
                    </button>
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
});
