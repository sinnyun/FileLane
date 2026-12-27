import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import { NodeKindIcon } from './nodes/BaseCanvasNode';
import { getFormatBadge, indexedEntryToPreviewItem } from './nodes/helpers';
import { VirtualScrollGrid } from '@shared/VirtualScrollGrid';
import type { FolderChildrenPage } from '../types/workspaceActions';

export interface SideExpandFrameProps {
  folder: CanvasItem;
  childrenItems: CanvasItem[];
  listFolderChildren?: (
    parentPath: string,
    offset?: number,
    limit?: number,
  ) => Promise<FolderChildrenPage>;
  requestFolderThumbnails?: (entries: readonly IndexedEntrySummary[]) => void;
  getLazyThumbMap?: () => ReadonlyMap<string, string>;
  subscribeLazyThumbs?: (listener: () => void) => () => void;
  onClose: () => void;
  onDragFile?: import('../types/workspaceActions').WorkspaceActions['startChildDrag'];
  onPinRef: (sourceFolderId: string, child: CanvasItem) => void;
  onOpenLightbox: (child: CanvasItem) => void;
}

const LAZY_PAGE_SIZE = 80;
const EMPTY_THUMB_MAP: ReadonlyMap<string, string> = new Map();

function leafName(path: string): string {
  const clean = path.replace(/[\\/]+$/, '');
  return clean.split(/[\\/]/).filter(Boolean).pop() || clean;
}

/**
 * Lattice side-by-side expanded FolderBrowseFrame opened when clicking a
 * stacked/large folder card (`堆叠旁展`), backed by virtualized scrolling and
 * paginated lazy directory queries (`fs:list-children`).
 */
export function SideExpandFrame({
  folder,
  childrenItems,
  listFolderChildren,
  requestFolderThumbnails,
  getLazyThumbMap,
  subscribeLazyThumbs,
  onClose,
  onDragFile,
  onPinRef,
  onOpenLightbox,
}: SideExpandFrameProps) {
  const isLazy =
    folder.metadata.lazyDirectory === true && Boolean(folder.sourcePath) && Boolean(listFolderChildren);
  const rootKey = `${folder.id}::${folder.sourcePath ?? ''}`;
  const [pathState, setPathState] = useState<{ rootKey: string; stack: string[] }>({
    rootKey,
    stack: [],
  });
  const pathStack = useMemo(
    () => (pathState.rootKey === rootKey ? pathState.stack : []),
    [pathState.rootKey, pathState.stack, rootKey],
  );
  const activePath =
    isLazy && pathStack.length > 0 ? pathStack[pathStack.length - 1]! : folder.sourcePath ?? '';

  const requestKey = isLazy && activePath ? activePath : '';
  const [lazyState, setLazyState] = useState<{
    requestKey: string;
    entries: IndexedEntrySummary[];
    total: number;
  }>({
    requestKey: '',
    entries: [],
    total: 0,
  });
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (!requestKey || !listFolderChildren) {
      return;
    }
    let cancelled = false;
    void listFolderChildren(requestKey, 0, LAZY_PAGE_SIZE)
      .then((page) => {
        if (cancelled) {
          return;
        }
        setLazyState({
          requestKey,
          entries: page.entries,
          total: page.totalCount,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLazyState({ requestKey, entries: [], total: 0 });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [listFolderChildren, requestKey]);

  const lazyMatched = Boolean(requestKey) && lazyState.requestKey === requestKey;
  const lazyEntries = useMemo(
    () => (lazyMatched ? lazyState.entries : []),
    [lazyMatched, lazyState.entries],
  );
  const lazyTotal = lazyMatched ? lazyState.total : 0;
  const isInitialLoading = Boolean(requestKey) && !lazyMatched;

  const loadMore = useCallback(() => {
    if (!requestKey || !listFolderChildren || loadingMore || !lazyMatched || lazyEntries.length >= lazyTotal) {
      return;
    }
    setLoadingMore(true);
    void listFolderChildren(requestKey, lazyEntries.length, LAZY_PAGE_SIZE)
      .then((page) => {
        setLazyState((prev) => {
          if (prev.requestKey !== requestKey) {
            return prev;
          }
          const seen = new Set(prev.entries.map((e) => e.id));
          const appended = page.entries.filter((e) => !seen.has(e.id));
          return {
            requestKey,
            entries: appended.length > 0 ? [...prev.entries, ...appended] : prev.entries,
            total: page.totalCount,
          };
        });
        setLoadingMore(false);
      })
      .catch(() => setLoadingMore(false));
  }, [lazyEntries.length, lazyMatched, lazyTotal, listFolderChildren, loadingMore, requestKey]);

  const lazyThumbMap = useSyncExternalStore(
    (listener) => (subscribeLazyThumbs ? subscribeLazyThumbs(listener) : () => {}),
    () => (getLazyThumbMap ? getLazyThumbMap() : EMPTY_THUMB_MAP),
    () => EMPTY_THUMB_MAP,
  );

  const effectiveItems = useMemo<CanvasItem[]>(() => {
    if (!isLazy) {
      return childrenItems.map((child) => {
        if (child.kind === 'image' && !child.displayUrl) {
          const cached = lazyThumbMap.get(child.id);
          if (cached) {
            return { ...child, displayUrl: cached, loadedLod: 'lod1' as const };
          }
        }
        return child;
      });
    }
    return lazyEntries.map((entry) =>
      indexedEntryToPreviewItem(entry, folder.id, lazyThumbMap.get(entry.id) ?? null),
    );
  }, [childrenItems, folder.id, isLazy, lazyEntries, lazyThumbMap]);

  const lazyEntryById = useMemo(() => {
    const map = new Map<string, IndexedEntrySummary>();
    for (const entry of lazyEntries) {
      map.set(entry.id, entry);
    }
    return map;
  }, [lazyEntries]);

  const handleVisibleChange = useCallback(
    (visible: readonly CanvasItem[]) => {
      if (!requestFolderThumbnails) {
        return;
      }
      const needed: IndexedEntrySummary[] = [];
      for (const child of visible) {
        if (child.kind === 'image' && !child.displayUrl) {
          const entry = lazyEntryById.get(child.id);
          if (entry) {
            needed.push(entry);
          } else if (child.sourcePath) {
            needed.push({
              id: child.id,
              name: child.title,
              path: child.sourcePath,
              kind: child.kind,
              size: typeof child.metadata.size === 'number' ? child.metadata.size : 0,
              mtimeMs: typeof child.metadata.mtimeMs === 'number' ? child.metadata.mtimeMs : 0,
              mimeType: child.mimeType,
            });
          }
        }
      }
      if (needed.length > 0) {
        requestFolderThumbnails(needed);
      }
    },
    [lazyEntryById, requestFolderThumbnails],
  );

  return (
    <aside
      data-canvas-drag-source=""
      className="fl-rf-side-expand"
      data-testid="side-expand-frame"
      aria-label={`${folder.title} 旁展文件夹框`}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="fl-rf-side-expand-header">
        <div className="fl-rf-side-expand-title">
          <FolderOpenIcon size={14} />
          <span className="truncate">
            {pathStack.length > 0 ? leafName(activePath) : folder.title} · 旁展
          </span>
          <span className="fl-rf-folder-count">
            {isLazy ? lazyTotal : effectiveItems.length}
          </span>
        </div>
        <button type="button" className="fl-rf-btn-xs" onClick={onClose}>
          <XIcon size={12} />
          收起框
        </button>
      </div>

      {pathStack.length > 0 ? (
        <div className="fl-rf-folder-breadcrumb fl-rf-side-expand-breadcrumb">
          <button
            type="button"
            className="fl-rf-folder-mode-pill"
            onClick={() =>
              setPathState((prev) => ({
                rootKey,
                stack: prev.rootKey === rootKey ? prev.stack.slice(0, -1) : [],
              }))
            }
          >
            ← 上级
          </button>
          <span className="truncate" title={activePath}>
            {folder.title} / {pathStack.map(leafName).join(' / ')}
          </span>
        </div>
      ) : null}

      {effectiveItems.length === 0 ? (
        <div className="fl-rf-quickpeek-empty">
          {isInitialLoading || loadingMore ? '正在读取目录…' : '该文件夹暂无子项'}
        </div>
      ) : (
        <VirtualScrollGrid
          items={effectiveItems}
          columns={2}
          rowHeight={106}
          gap={8}
          className="fl-rf-side-expand-virtual"
          getKey={(child) => child.id}
          onVisibleItemsChange={handleVisibleChange}
          onEndReached={loadMore}
          renderItem={(child) => {
            const badge = getFormatBadge(child);
            const isSubFolder =
              (child.kind === 'folder' || child.kind === 'group') && Boolean(child.sourcePath);
            return (
              <div
                className="fl-rf-side-expand-card"
                onPointerDown={(event) => {
                  if (!(event.target as Element).closest('button')) onDragFile?.(folder.id, child, event);
                }}
                onClick={() => {
                  if (isSubFolder && isLazy && child.sourcePath) {
                    const nextPath = child.sourcePath;
                    setPathState((prev) => ({
                      rootKey,
                      stack: prev.rootKey === rootKey ? [...prev.stack, nextPath] : [nextPath],
                    }));
                  }
                }}
                onDoubleClick={() => {
                  if (isSubFolder && isLazy && child.sourcePath) {
                    const nextPath = child.sourcePath;
                    setPathState((prev) => ({
                      rootKey,
                      stack: prev.rootKey === rootKey ? [...prev.stack, nextPath] : [nextPath],
                    }));
                  } else {
                    onOpenLightbox(child);
                  }
                }}
              >
                <div className="fl-rf-side-expand-thumb">
                  {child.kind === 'image' && child.displayUrl ? (
                    <img
                      src={child.displayUrl}
                      alt={child.title}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                    />
                  ) : (
                    <NodeKindIcon kind={child.kind} size={18} />
                  )}
                  {badge ? (
                    <span
                      className="fl-rf-folder-tile-badge"
                      style={{ background: badge.bg, color: badge.fg }}
                    >
                      {badge.label}
                    </span>
                  ) : null}
                </div>
                <div className="fl-rf-side-expand-meta">
                  <span className="truncate">{child.title}</span>
                  <button
                    type="button"
                    className="fl-rf-qp-row-btn"
                    title="作为独立引用卡钉到画布"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPinRef(folder.id, child);
                    }}
                  >
                    +引用
                  </button>
                </div>
              </div>
            );
          }}
        />
      )}
    </aside>
  );
}
