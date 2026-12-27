import { memo, useEffect, useMemo, useRef, useState } from 'react';
import ChevronRightIcon from 'kubai-icons-react/line/icons/chevron-right';
import FileIcon from 'kubai-icons-react/line/icons/file';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  AddressBreadcrumbBar,
  canNavigateBack,
  canNavigateForward,
  defaultNormalizePath,
  formatFileSize,
  getFileExtension,
  mediaCategoryOf,
  type FileBrowserItem,
  type NavigationHistoryState,
} from '../../file-browser';
import type { FrontendKernel } from '../../kernel/kernel';
import { getParentPath, splitPathBreadcrumbs } from '../../shell/projectStore';

export interface MillerColumnsViewProps {
  kernel: FrontendKernel;
  currentPath: string;
  history: NavigationHistoryState;
  showHidden: boolean;
  isFavorite: (path: string) => boolean;
  refreshTick: number;
  selectedPath: string | null;
  onNavigate: (path: string) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onGoHistoryIndex: (index: number) => void;
  onRefresh: () => void;
  onToggleFavorite: (path: string) => void;
  onSelectItem: (item: FileBrowserItem | null) => void;
  onOpenItem: (item: FileBrowserItem) => void;
  onQuickLook: (item: FileBrowserItem) => void;
  onCreateFolder: (parentPath: string) => void;
}

function toBrowserItem(entry: IndexedEntrySummary): FileBrowserItem {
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

/**
 * OneCommander-style Miller Columns browser view.
 * Displays ancestor directory columns side by side and smoothly scrolls to the active column.
 */
export const MillerColumnsView = memo(function MillerColumnsView({
  kernel,
  currentPath,
  history,
  showHidden,
  isFavorite,
  refreshTick,
  selectedPath,
  onNavigate,
  onGoBack,
  onGoForward,
  onGoHistoryIndex,
  onRefresh,
  onToggleFavorite,
  onSelectItem,
  onOpenItem,
  onQuickLook,
  onCreateFolder,
}: MillerColumnsViewProps) {
  const [columnCache, setColumnCache] = useState<Map<string, IndexedEntrySummary[]>>(() => new Map());
  const [loadingCols, setLoadingCols] = useState<Set<string>>(() => new Set());
  const [filterText, setFilterText] = useState('');
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const breadcrumbs = useMemo(
    () => (currentPath ? splitPathBreadcrumbs(currentPath) : []),
    [currentPath],
  );
  const canGoUp = currentPath ? getParentPath(currentPath) !== null : false;
  const favActive = currentPath ? isFavorite(currentPath) : false;

  useEffect(() => {
    if (breadcrumbs.length === 0) return;
    let alive = true;
    for (const seg of breadcrumbs) {
      const key = `${defaultNormalizePath(seg.path)}#${refreshTick}#${showHidden}`;
      if (columnCache.has(key)) continue;
      setLoadingCols((prev) => new Set(prev).add(key));
      void kernel.bridge
        .invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
          parentPath: seg.path,
          offset: 0,
          limit: 500,
          includeHidden: showHidden,
        })
        .then((res) => {
          if (!alive) return;
          setColumnCache((prev) => {
            const next = new Map(prev);
            next.set(key, res.entries);
            return next;
          });
        })
        .catch(() => {
          if (!alive) return;
          setColumnCache((prev) => {
            const next = new Map(prev);
            next.set(key, []);
            return next;
          });
        })
        .finally(() => {
          if (!alive) return;
          setLoadingCols((prev) => {
            const next = new Set(prev);
            next.delete(key);
            return next;
          });
        });
    }
    return () => {
      alive = false;
    };
  }, [breadcrumbs, kernel.bridge, refreshTick, showHidden, columnCache]);

  // Auto-scroll right to reveal the newest column
  useEffect(() => {
    const el = scrollerRef.current;
    if (el) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [breadcrumbs.length]);

  const normalizedFilter = filterText.trim().toLowerCase();

  return (
    <div className="fl-bw-columns-wrap" data-testid="bw-miller-columns">
      <div className="fl-bw-columns-top">
        <AddressBreadcrumbBar
          currentPath={currentPath}
          breadcrumbs={breadcrumbs}
          canGoBack={canNavigateBack(history)}
          canGoForward={canNavigateForward(history)}
          canGoUp={canGoUp}
          historyEntries={history.entries}
          historyIndex={history.index}
          onGoBack={onGoBack}
          onGoForward={onGoForward}
          onGoUp={() => {
            const parent = currentPath ? getParentPath(currentPath) : null;
            if (parent) onNavigate(parent);
          }}
          onRefresh={onRefresh}
          onNavigate={onNavigate}
          onSelectHistoryIndex={onGoHistoryIndex}
          trailingSlot={
            currentPath ? (
              <button
                type="button"
                className={favActive ? 'fl-fb-icon-btn is-fav' : 'fl-fb-icon-btn'}
                title={favActive ? '取消收藏' : '收藏当前文件夹'}
                aria-label={favActive ? '取消收藏' : '收藏当前文件夹'}
                onClick={() => onToggleFavorite(currentPath)}
              >
                {favActive ? '★' : '☆'}
              </button>
            ) : null
          }
        />
        <div className="fl-bw-columns-bar">
          <input
            type="search"
            className="fl-bw-columns-filter"
            placeholder="筛选当前列…"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />
          <button
            type="button"
            disabled={!currentPath}
            onClick={() => {
              if (currentPath) onCreateFolder(currentPath);
            }}
          >
            新建文件夹
          </button>
        </div>
      </div>

      <div className="fl-bw-columns-scroller" ref={scrollerRef}>
        {breadcrumbs.length === 0 ? (
          <div className="fl-fb-state">
            <h4>尚未选择目录</h4>
            <p>从左侧选择驱动器或收藏夹开始使用分栏列视图</p>
          </div>
        ) : (
          breadcrumbs.map((seg, colIdx) => {
            const key = `${defaultNormalizePath(seg.path)}#${refreshTick}#${showHidden}`;
            const rawEntries = columnCache.get(key) ?? [];
            const isLoading = loadingCols.has(key);
            const isLastCol = colIdx === breadcrumbs.length - 1;
            const nextSegKey =
              colIdx < breadcrumbs.length - 1
                ? defaultNormalizePath(breadcrumbs[colIdx + 1]!.path)
                : null;
            const filtered =
              isLastCol && normalizedFilter
                ? rawEntries.filter((e) => e.name.toLowerCase().includes(normalizedFilter))
                : rawEntries;

            return (
              <div
                key={seg.path}
                className={isLastCol ? 'fl-bw-column is-active' : 'fl-bw-column'}
              >
                <div className="fl-bw-column-header" title={seg.path}>
                  <span className="truncate">{seg.label}</span>
                  <small>{filtered.length}</small>
                </div>
                <div className="fl-bw-column-list">
                  {isLoading && rawEntries.length === 0 ? (
                    <div className="fl-bw-tree-hint">加载中…</div>
                  ) : filtered.length === 0 ? (
                    <div className="fl-bw-tree-hint">空</div>
                  ) : (
                    filtered.map((entry) => {
                      const isDir = entry.kind === 'folder';
                      const entryKey = defaultNormalizePath(entry.path);
                      const isSelected =
                        (nextSegKey !== null && entryKey === nextSegKey) ||
                        (selectedPath !== null && entryKey === defaultNormalizePath(selectedPath));
                      const item = toBrowserItem(entry);
                      return (
                        <button
                          key={entry.path}
                          type="button"
                          className={isSelected ? 'fl-bw-col-item is-selected' : 'fl-bw-col-item'}
                          title={entry.path}
                          onClick={() => {
                            if (isDir) {
                              onSelectItem(item);
                              onNavigate(entry.path);
                            } else {
                              onSelectItem(item);
                            }
                          }}
                          onDoubleClick={() => {
                            if (!isDir) onOpenItem(item);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === ' ' && !isDir) {
                              e.preventDefault();
                              onQuickLook(item);
                            }
                          }}
                        >
                          {isDir ? <FolderIcon size={13} /> : <FileIcon size={13} />}
                          <span className="fl-bw-col-item-name">{entry.name}</span>
                          {isDir ? (
                            <ChevronRightIcon size={11} />
                          ) : (
                            <small className="fl-bw-col-item-size">{formatFileSize(entry.size)}</small>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});
