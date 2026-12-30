import { acquireDirectoryWatch, watchRescanTouches } from '../../services/directoryWatch';
import { parentFsPath } from '../logic/folderIncremental';
import { archiveCollection } from '../../file-tools/externalDrop';
import { FolderPlusIcon, MoreHorizontalIcon, ChevronRightIcon, FileIcon, FolderIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { extensions, shortcuts, selectExtension } from '../../services/filePreferences';
import { canDragToWindows, dragPaths } from '../../file-tools/nativeDrag';
import { useBrowserDrag } from '../../file-browser/components/useBrowserDrag';
import { toPhysicalScreenPos } from '../../file-tools/nativeMenu';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  AddressBreadcrumbBar,
  canNavigateBack,
  canNavigateForward,
  defaultNormalizePath,
  formatFileSize,
  getFileExtension,
  getFileStem,
  mediaCategoryOf,
  type FileBrowserClipboardState,
  type FileBrowserItem,
  type NavigationHistoryState,
} from '../../file-browser';
import type { FrontendKernel } from '../../kernel/kernel';
import { getParentPath, splitPathBreadcrumbs } from '../../shell/projectStore';
import { summarizeListing, type FolderSummary } from '../logic/folderListing';
import {
  BrowserContextMenu,
  type BrowserContextMenuRequest,
} from './BrowserContextMenu';

export interface MillerColumnsViewProps {
  kernel: FrontendKernel;
  currentPath: string;
  filterQuery?: string;
  addressProjectAction?: import('react').ReactNode;
  history: NavigationHistoryState;
  showHidden: boolean;
  refreshTick: number;
  selectedPath: string | null;
  clipboard?: FileBrowserClipboardState | null;
  renamingItemId?: string | null;
  onRenamingChange?: (id: string | null) => void;
  onRenameItem?: (item: FileBrowserItem, newName: string) => Promise<void>;
  onNavigate: (path: string) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onGoHistoryIndex: (index: number) => void;
  onRefresh: () => void;
  onSelectItem: (item: FileBrowserItem | null) => void;
  onSummaryChange?: (summary: FolderSummary) => void;
  onOpenItem: (item: FileBrowserItem) => void;
  onQuickLook: (item: FileBrowserItem) => void;
  onCreateFolder: (parentPath: string) => void;
  onRenameRequest?: (item: FileBrowserItem) => void;
  onCopyItems?: (items: FileBrowserItem[]) => void;
  onCutItems?: (items: FileBrowserItem[]) => void;
  onPaste?: (targetDir: string) => void;
  onDeleteItems?: (items: FileBrowserItem[], permanent: boolean) => void;
  onDropPaths?: (sourcePaths: string[], targetDir: string, mode: 'copy' | 'move') => void;
  onUndo?: () => void;
  onSelectionChange?: (ids: Set<string>, items: FileBrowserItem[]) => void;
  onRevealPath?: (path: string) => void;
  onOpenLocation?: (targetPath: string) => void;
  onNewFileCreated?: (filePath: string) => void;
  onCopyPaths?: (items: FileBrowserItem[], quoted: boolean, fallbackPath?: string) => void;
  onShowProperties?: (items: FileBrowserItem[], currentPath: string) => void;
  onPromoteToProject?: (path: string) => void;
  pendingSelectPath?: { path: string; rename?: boolean } | null;
  onPendingSelectConsumed?: () => void;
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
  filterQuery,
  addressProjectAction,
  history,
  showHidden,
  refreshTick,
  selectedPath,
  clipboard = null,
  renamingItemId = null,
  onRenamingChange,
  onRenameItem,
  onNavigate,
  onGoBack,
  onGoForward,
  onGoHistoryIndex,
  onRefresh,
  onSelectItem,
  onSummaryChange,
  onOpenItem,
  onQuickLook,
  onCreateFolder,
  onRenameRequest,
  onCopyItems,
  onCutItems,
  onPaste,
  onDeleteItems,
  onDropPaths,
  onUndo,
  onSelectionChange,
  onRevealPath,
  onOpenLocation,
  onNewFileCreated,
  onCopyPaths,
  onShowProperties,
  onPromoteToProject,
  pendingSelectPath,
  onPendingSelectConsumed,
}: MillerColumnsViewProps) {
  const [showExtensions] = extensions.useValue();
  const completePath = useCallback(async (query:string) => {
    if(!kernel.bridge.isTauri?.())return [];
    return (await kernel.bridge.invoke(IPC_COMMANDS.FS_TOOLS,{op:'complete',query,hidden:showHidden})).paths ?? [];
  },[kernel.bridge,showHidden]);
  const [columnCache, setColumnCache] = useState<Map<string, IndexedEntrySummary[]>>(() => new Map());
  const [totals,setTotals]=useState<Map<string,number>>(()=>new Map());
  const [loadingCols, setLoadingCols] = useState<Set<string>>(() => new Set());
  const [filterText, setFilterText] = useState('');
  const [menu, setMenu] = useState<BrowserContextMenuRequest | null>(null);
  const [renameDraft, setRenameDraft] = useState<string|null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<Set<string>>(() => new Set());
  const anchorRef = useRef<string | null>(null);
  const startDrag = useBrowserDrag(
    scrollerRef,
    currentPath,
    onDropPaths
      ? (sourcePaths, targetDir, mode) => {
          const dest = targetDir || currentPath;
          if (dest) onDropPaths(sourcePaths, dest, mode);
        }
      : undefined,
    canDragToWindows(kernel.bridge) ? (items) => dragPaths(kernel.ctx, items.map((it) => it.path)) : undefined,
    (target, paths) => kernel.ctx.emit('archive:collect', archiveCollection(target, paths)),
  );

  const openColumnMenu = (
    item: FileBrowserItem | null,
    colPath: string,
    event: MouseEvent<HTMLElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    if (item) {
      onSelectItem(item);
    }
    const targetItems = item ? [item] : [];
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
      currentPath: colPath,
    };

    setMenu(nextRequest);
  };

  const breadcrumbs = useMemo(
    () => (currentPath ? splitPathBreadcrumbs(currentPath) : []),
    [currentPath],
  );
  const canGoUp = currentPath ? getParentPath(currentPath) !== null : false;

  const activeColumn = columnCache.get(
    `${defaultNormalizePath(currentPath)}#${refreshTick}#${showHidden}`,
  );
  useEffect(() => {
    onSummaryChange?.(summarizeListing(activeColumn ?? []));
  }, [activeColumn, onSummaryChange]);

  const allLoadedItems = useMemo(() => {
    const out: FileBrowserItem[] = [];
    for (const seg of breadcrumbs) {
      const key = `${defaultNormalizePath(seg.path)}#${refreshTick}#${showHidden}`;
      const list = columnCache.get(key);
      if (list) {
        for (const entry of list) {
          out.push(toBrowserItem(entry));
        }
      }
    }
    return out;
  }, [breadcrumbs, columnCache, refreshTick, showHidden]);

  const selectedItem = useMemo(() => {
    if (!selectedPath) return null;
    const norm = defaultNormalizePath(selectedPath);
    return allLoadedItems.find((it) => defaultNormalizePath(it.path) === norm) ?? null;
  }, [allLoadedItems, selectedPath]);

  const [editingId,setEditingId]=useState(renamingItemId);
  if(editingId!==renamingItemId){
    setEditingId(renamingItemId);
    setRenameDraft(null);
  }
  // Focus & select stem when inline rename starts in Miller columns
  useEffect(() => {
    if (!renamingItemId) return;
    const norm = defaultNormalizePath(renamingItemId);
    const target = allLoadedItems.find((it) => defaultNormalizePath(it.path) === norm);
    if (!target) return;

    window.setTimeout(() => {
      const input = renameInputRef.current;
      if (!input) return;
      input.focus();
      const stem = selectExtension.value ? target.name : getFileStem(target.name, target.isDir);
      input.setSelectionRange(0, stem.length);
    }, 0);
  }, [renamingItemId, allLoadedItems]);

  // Select / rename once a newly created or located target loads in any column
  useEffect(() => {
    if (!pendingSelectPath) return;
    const norm = defaultNormalizePath(pendingSelectPath.path);
    const match = allLoadedItems.find((it) => defaultNormalizePath(it.path) === norm);
    if (!match) return;
    onSelectItem(match);
    if (pendingSelectPath.rename) {
      onRenamingChange?.(match.id);
    }
    onPendingSelectConsumed?.();
  }, [pendingSelectPath, allLoadedItems, onSelectItem, onRenamingChange, onPendingSelectConsumed]);

  const commitRename = async (item: FileBrowserItem) => {
    const trimmed = (renameDraft??item.name).trim();
    onRenamingChange?.(null);
    if (!trimmed || trimmed === item.name || !onRenameItem) {
      return;
    }
    await onRenameItem(item, trimmed);
  };

  const handleContainerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const isEditable =
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);
    if (shortcuts.refresh.matches(e)) {
      e.preventDefault();
      onRefresh();
      return;
    }
    if (isEditable) return;

    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && onUndo) {
      e.preventDefault();
      onUndo();
      return;
    }
    const multiPicked =
      multiSelectedIds.size > 0
        ? allLoadedItems.filter((it) => multiSelectedIds.has(it.id))
        : [];
    const picked = multiPicked.length > 0 ? multiPicked : selectedItem ? [selectedItem] : [];
    if (shortcuts.create.matches(e)) {
      if (currentPath) {
        e.preventDefault();
        onCreateFolder(currentPath);
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
      if (onCopyPaths) {
        e.preventDefault();
        onCopyPaths(picked, false, currentPath);
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.key.toLowerCase() === 'c') {
      if (onCopyPaths) {
        e.preventDefault();
        onCopyPaths(picked, true, currentPath);
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c' && picked.length > 0) {
      e.preventDefault();
      onCopyItems?.(picked);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'x' && picked.length > 0) {
      e.preventDefault();
      onCutItems?.(picked);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'v' && currentPath) {
      e.preventDefault();
      onPaste?.(selectedItem?.isDir ? selectedItem.path : currentPath);
      return;
    }
    if (shortcuts.rename.matches(e) && selectedItem) {
      e.preventDefault();
      onRenameRequest?.(selectedItem);
      return;
    }
    if (e.key === 'Delete' && picked.length > 0) {
      e.preventDefault();
      onDeleteItems?.(picked, e.shiftKey);
      return;
    }
    if (e.altKey && e.key === 'Enter' && onShowProperties) {
      e.preventDefault();
      onShowProperties(picked, currentPath);
      return;
    }
  };

  const cached = useRef(columnCache);
  useEffect(() => { cached.current = columnCache; }, [columnCache]);
  useEffect(() => {
    if (!breadcrumbs.length) return;
    let alive = true;
    const versions = new Map<string, number>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const releases: Array<() => void> = [];
    const columns = breadcrumbs.map(({ path }) => ({ path, norm: defaultNormalizePath(path),
      key: [defaultNormalizePath(path), refreshTick, showHidden].join('#') }));
    const refreshColumn = async ({ path, key }: typeof columns[number]) => {
      const version = (versions.get(key) ?? 0) + 1;
      versions.set(key, version);
      const keep = Math.max(500, cached.current.get(key)?.length ?? 0);
      const entries: IndexedEntrySummary[] = [];
      let total = 0;
      try {
        do {
          const page = await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
            parentPath: path, offset: entries.length, limit: 500, includeHidden: showHidden,
          });
          if (!alive || version !== versions.get(key)) return;
          total = page.totalCount;
          entries.push(...page.entries);
          if (!page.entries.length) break;
        } while (entries.length < keep && entries.length < total);
      } catch {
        if (!alive || version !== versions.get(key) || cached.current.has(key)) return;
      }
      setTotals(prev => new Map(prev).set(key, total));
      setColumnCache(prev => new Map(prev).set(key, entries));
    };
    const unsubscribe = kernel.ctx.on('fs:items-changed', ({ rootPath, changes, rescanRequired }) => {
      const parents = new Set(changes.map(c => parentFsPath(c.path)));
      for (const col of columns) {
        if (!parents.has(col.norm) && !(rescanRequired && watchRescanTouches(col.path, rootPath, false))) continue;
        clearTimeout(timers.get(col.key));
        timers.set(col.key, setTimeout(() => { void refreshColumn(col); }, 80));
      }
    });
    for (const col of columns) {
      releases.push(acquireDirectoryWatch(kernel.bridge, col.path));
      void refreshColumn(col);
    }
    return () => { alive = false; unsubscribe(); timers.forEach(clearTimeout); releases.forEach(fn => fn()); };
  }, [breadcrumbs, kernel.bridge, kernel.ctx, refreshTick, showHidden]);

  const loadNext = async(key:string,path:string,entries:IndexedEntrySummary[])=>{
    setLoadingCols(prev=>new Set(prev).add(key));
    try{
      const page=await kernel.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN,{parentPath:path,offset:entries.length,limit:500,includeHidden:showHidden});
      setTotals(prev=>new Map(prev).set(key,page.totalCount));
      setColumnCache(prev=>prev.get(key)===entries?new Map(prev).set(key,[...entries,...page.entries]):prev);
    }catch(e){kernel.ui.pushToast(String(e),'error')}
    finally{setLoadingCols(prev=>{const next=new Set(prev);next.delete(key);return next})}
  };
  // Auto-scroll right to reveal the newest column
  useEffect(() => {
    const el = scrollerRef.current;
    if (el && breadcrumbs.length) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [breadcrumbs.length]);

  const normalizedFilter = (filterQuery ?? filterText).trim().toLowerCase();

  return (
    <div
      className="fl-bw-columns-wrap"
      data-testid="bw-miller-columns"
      onKeyDown={handleContainerKeyDown}
    >
      <div className="fl-bw-columns-top">
        <AddressBreadcrumbBar completePath={completePath} trailingSlot={addressProjectAction}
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
        />
        <div className="fl-bw-columns-bar">
          {filterQuery === undefined && <input
            type="search"
            className="fl-bw-columns-filter"
            placeholder="筛选当前列…"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />}
          <button
            type="button"
            disabled={!currentPath}
            onClick={() => {
              if (currentPath) onCreateFolder(currentPath);
            }}
          >
            <FolderPlusIcon size={14} aria-hidden="true" /> 新建文件夹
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
            const isLoading = !columnCache.has(key) || loadingCols.has(key);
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
                  <MiddleEllipsis className="truncate" text={seg.label} title={seg.path} style={{flex:"1 1 0"}}/>
                  {rawEntries.length<(totals.get(key)??0)?<button className="fl-bw-btn" disabled={isLoading} onClick={()=>void loadNext(key,seg.path,rawEntries)}><MoreHorizontalIcon size={14} aria-hidden="true" /> 更多 {rawEntries.length}/{totals.get(key)}</button>:<small>{filtered.length}</small>}
                </div>
                <div
                  className="fl-bw-column-list"
                  data-drop-dir={onDropPaths ? seg.path : undefined}
                  onContextMenu={(e) => {
                    const target = e.target;
                    const isBlank = !(
                      target instanceof Element && target.closest('.fl-bw-col-item, input')
                    );
                    if (isBlank) {
                      openColumnMenu(null, seg.path, e);
                    }
                  }}
                >
                  {isLoading && rawEntries.length === 0 ? (
                    <div className="fl-bw-tree-hint">加载中…</div>
                  ) : filtered.length === 0 ? (
                    <div className="fl-bw-tree-hint">空</div>
                  ) : (
                    filtered.map((entry) => {
                      const isDir = entry.kind === 'folder';
                      const entryKey = defaultNormalizePath(entry.path);
                      const item = toBrowserItem(entry);
                      const isSelected =
                        multiSelectedIds.has(item.id) ||
                        (nextSegKey !== null && entryKey === nextSegKey) ||
                        (selectedPath !== null && entryKey === defaultNormalizePath(selectedPath));
                      const isRenaming =
                        renamingItemId !== null &&
                        defaultNormalizePath(renamingItemId) === entryKey;
                      if (isRenaming) {
                        return (
                          <div
                            key={entry.path}
                            className="fl-bw-col-item is-selected"
                            title={entry.path}
                          >
                            {isDir ? <FolderIcon size={13} /> : <FileIcon size={13} />}
                            <input
                              ref={renameInputRef}
                              type="text"
                              className="fl-fb-rename-input"
                              aria-label="重命名"
                              value={renameDraft??item.name}
                              onClick={(e) => e.stopPropagation()}
                              onDoubleClick={(e) => e.stopPropagation()}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onBlur={() => void commitRename(item)}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void commitRename(item);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  onRenamingChange?.(null);
                                }
                              }}
                            />
                          </div>
                        );
                      }
                      return (
                        <button
                          key={entry.path}
                          type="button"
                          data-drop-dir={isDir ? entry.path : undefined}
                          className={isSelected ? 'fl-bw-col-item is-selected' : 'fl-bw-col-item'}
                          title={entry.path}
                          onPointerDown={(event) =>
                            startDrag(event, () =>
                              multiSelectedIds.has(item.id) && multiSelectedIds.size > 1
                                ? allLoadedItems.filter((it) => multiSelectedIds.has(it.id))
                                : [item],
                            )
                          }
                          onClick={(event) => {
                            const isCtrl = event.ctrlKey || event.metaKey;
                            const isShift = event.shiftKey;
                            if (isShift && anchorRef.current) {
                              const colItems = filtered.map(toBrowserItem);
                              const aIdx = colItems.findIndex((it) => it.id === anchorRef.current);
                              const tIdx = colItems.findIndex((it) => it.id === item.id);
                              if (aIdx >= 0 && tIdx >= 0) {
                                const [s, e] = aIdx <= tIdx ? [aIdx, tIdx] : [tIdx, aIdx];
                                const next = new Set(isCtrl ? multiSelectedIds : []);
                                for (let i = s; i <= e; i++) next.add(colItems[i]!.id);
                                setMultiSelectedIds(next);
                                onSelectionChange?.(next, allLoadedItems.filter((it) => next.has(it.id)));
                                onSelectItem(item);
                                return;
                              }
                            }
                            if (isCtrl) {
                              const next = new Set(multiSelectedIds);
                              if (next.has(item.id)) next.delete(item.id);
                              else next.add(item.id);
                              anchorRef.current = item.id;
                              setMultiSelectedIds(next);
                              onSelectionChange?.(next, allLoadedItems.filter((it) => next.has(it.id)));
                              onSelectItem(item);
                              return;
                            }
                            anchorRef.current = item.id;
                            const single = new Set([item.id]);
                            setMultiSelectedIds(single);
                            onSelectionChange?.(single, [item]);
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
                          onContextMenu={(e) => openColumnMenu(item, seg.path, e)}
                          onKeyDown={(e) => {
                            if (shortcuts.preview.matches(e) && !isDir && isSelected) {
                              e.preventDefault();
                              e.stopPropagation();
                              if(!e.repeat)onQuickLook(item);
                            }
                          }}
                        >
                          {isDir ? <FolderIcon size={13} /> : <FileIcon size={13} />}
                          <MiddleEllipsis className="fl-bw-col-item-name" text={showExtensions ? entry.name : getFileStem(entry.name, isDir)} title={entry.name} aria-label={entry.name}/>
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

      <BrowserContextMenu
        kernel={kernel}
        request={menu}
        isDualMode={false}
        clipboard={clipboard}
        onClose={() => setMenu(null)}
        onRefresh={onRefresh}
        onNavigate={onNavigate}
        onOpenItem={onOpenItem}
        onQuickLook={onQuickLook}
        onRenameStart={(item) => onRenameRequest?.(item)}
        onCopyItems={(list) => onCopyItems?.(list)}
        onCutItems={(list) => onCutItems?.(list)}
        onPaste={(dir) => onPaste?.(dir)}
        onCreateFolder={onCreateFolder}
        onDeleteItems={(list, permanent) => onDeleteItems?.(list, permanent)}
        onRevealPath={(path) => onRevealPath?.(path)}
        onOpenLocation={onOpenLocation}
        onNewFileCreated={onNewFileCreated}
        onPromoteToProject={onPromoteToProject}
      />
    </div>
  );
});
