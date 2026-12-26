import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import LayersIcon from 'kubai-icons-react/line/icons/layers';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import { getFormatBadge, indexedEntryToPreviewItem, parseVersionEntries } from './nodes/helpers';
import { NodeKindIcon } from './nodes/BaseCanvasNode';
import { VirtualScrollGrid } from './VirtualScrollGrid';
import type { FolderChildrenPage, QuickPeekMode } from '../types/workspaceActions';

export interface QuickPeekPopoverProps {
  item: CanvasItem;
  mode: QuickPeekMode;
  anchorX: number;
  anchorY: number;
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
  onModeChange: (mode: QuickPeekMode) => void;
  onSelectVersion: (itemId: string, versionId: string) => void;
  onPinRef: (sourceFolderId: string, child: CanvasItem) => void;
  onOpenLightbox: (child: CanvasItem) => void;
}

const POPOVER_WIDTH = 320;
const POPOVER_HEIGHT = 380;
const LAZY_PAGE_SIZE = 60;
const EMPTY_THUMB_MAP: ReadonlyMap<string, string> = new Map();

function leafName(path: string): string {
  const clean = path.replace(/[\\/]+$/, '');
  return clean.split(/[\\/]/).filter(Boolean).pop() || clean;
}

/**
 * Unified Lattice QuickPeekPopover:
 * - Virtualized folder browser with lazy level-by-level loading and subfolder drill-down
 * - Switches between `folder` (速览) and `version` (版本封面) modes in a single component
 * - Clamps position inside the viewport
 */
export function QuickPeekPopover({
  item,
  mode,
  anchorX,
  anchorY,
  childrenItems,
  listFolderChildren,
  requestFolderThumbnails,
  getLazyThumbMap,
  subscribeLazyThumbs,
  onClose,
  onModeChange,
  onSelectVersion,
  onPinRef,
  onOpenLightbox,
}: QuickPeekPopoverProps) {
  const [closing, setClosing] = useState(false);
  const isLazy = item.metadata.lazyDirectory === true && Boolean(item.sourcePath) && Boolean(listFolderChildren);
  const rootKey = `${item.id}::${item.sourcePath ?? ''}`;
  const [pathState, setPathState] = useState<{ rootKey: string; stack: string[] }>({
    rootKey,
    stack: [],
  });
  const pathStack = useMemo(
    () => (pathState.rootKey === rootKey ? pathState.stack : []),
    [pathState.rootKey, pathState.stack, rootKey],
  );
  const activePath =
    isLazy && pathStack.length > 0 ? pathStack[pathStack.length - 1]! : item.sourcePath ?? '';

  const requestKey = isLazy && mode === 'folder' && activePath ? activePath : '';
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

  const handleClose = useCallback(() => {
    setClosing(true);
    window.setTimeout(onClose, 140);
  }, [onClose]);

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleClose]);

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
      indexedEntryToPreviewItem(entry, item.id, lazyThumbMap.get(entry.id) ?? null),
    );
  }, [childrenItems, isLazy, item.id, lazyEntries, lazyThumbMap]);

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
      const imgEntries: IndexedEntrySummary[] = [];
      for (const child of visible) {
        if (child.kind === 'image' && !child.displayUrl) {
          const entry = lazyEntryById.get(child.id);
          if (entry) {
            imgEntries.push(entry);
          } else if (child.sourcePath) {
            imgEntries.push({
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
      if (imgEntries.length > 0) {
        requestFolderThumbnails(imgEntries);
      }
    },
    [lazyEntryById, requestFolderThumbnails],
  );

  const left =
    typeof window !== 'undefined'
      ? Math.max(12, Math.min(anchorX, window.innerWidth - POPOVER_WIDTH - 12))
      : anchorX;
  const top =
    typeof window !== 'undefined'
      ? Math.max(12, Math.min(anchorY, window.innerHeight - POPOVER_HEIGHT - 12))
      : anchorY;

  const versions = parseVersionEntries(item);
  const activeVersionId =
    typeof item.metadata.activeVersionId === 'string'
      ? item.metadata.activeVersionId
      : versions[0]?.id;

  return (
    <div
      className={closing ? 'fl-rf-quickpeek is-closing' : 'fl-rf-quickpeek'}
      style={{ left: `${left}px`, top: `${top}px`, width: `${POPOVER_WIDTH}px` }}
      role="dialog"
      aria-label="悬浮速览面板"
      data-testid="quick-peek-popover"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="fl-rf-quickpeek-header">
        <div className="fl-rf-quickpeek-title">
          {mode === 'folder' ? <FolderOpenIcon size={14} /> : <LayersIcon size={14} />}
          <span className="truncate">
            {pathStack.length > 0 ? leafName(activePath) : item.title}
          </span>
          {mode === 'folder' ? (
            <span className="fl-rf-folder-count">
              {isLazy ? lazyTotal : effectiveItems.length}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="fl-rf-icon-btn"
          aria-label="收起悬浮面板"
          onClick={handleClose}
        >
          <XIcon size={13} />
        </button>
      </div>

      <div className="fl-rf-quickpeek-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'folder'}
          className={mode === 'folder' ? 'fl-rf-qp-tab is-active' : 'fl-rf-qp-tab'}
          onClick={() => onModeChange('folder')}
        >
          文件夹
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'version'}
          className={mode === 'version' ? 'fl-rf-qp-tab is-active' : 'fl-rf-qp-tab'}
          onClick={() => onModeChange('version')}
        >
          版本封面
        </button>
      </div>

      {mode === 'folder' ? (
        <div className="fl-rf-quickpeek-body fl-rf-quickpeek-body--virtual">
          {pathStack.length > 0 ? (
            <div className="fl-rf-folder-breadcrumb">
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
              <span className="truncate">{pathStack.map(leafName).join(' / ')}</span>
            </div>
          ) : null}

          {effectiveItems.length === 0 ? (
            <div className="fl-rf-quickpeek-empty">
              {isInitialLoading || loadingMore ? '正在读取目录…' : '当前项目暂无子文件'}
            </div>
          ) : (
            <VirtualScrollGrid
              items={effectiveItems}
              columns={2}
              rowHeight={96}
              gap={6}
              className="fl-rf-quickpeek-virtual"
              getKey={(child) => child.id}
              onVisibleItemsChange={handleVisibleChange}
              onEndReached={loadMore}
              renderItem={(child) => {
                const badge = getFormatBadge(child);
                const isSubFolder = (child.kind === 'folder' || child.kind === 'group') && Boolean(child.sourcePath);
                return (
                  <div
                    className="fl-rf-quickpeek-img-card"
                    title={
                      isSubFolder
                        ? `点击进入「${child.title}」`
                        : `${child.title}（点击放大，按钮钉到画布）`
                    }
                    onClick={() => {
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
                    {child.kind === 'image' && child.displayUrl ? (
                      <img
                        src={child.displayUrl}
                        alt={child.title}
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                      />
                    ) : (
                      <div className="fl-rf-quickpeek-img-ph">
                        <NodeKindIcon kind={child.kind} size={18} />
                        {badge ? (
                          <span
                            className="fl-rf-folder-tile-badge"
                            style={{ background: badge.bg, color: badge.fg }}
                          >
                            {badge.label}
                          </span>
                        ) : null}
                      </div>
                    )}
                    <button
                      type="button"
                      className="fl-rf-quickpeek-pin"
                      title="作为独立引用卡钉到画布（保留原文件）"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPinRef(item.id, child);
                      }}
                    >
                      +引用
                    </button>
                    <span className="fl-rf-quickpeek-img-name truncate">{child.title}</span>
                  </div>
                );
              }}
            />
          )}
        </div>
      ) : (
        <div className="fl-rf-quickpeek-body">
          {versions.length === 0 ? (
            <div className="fl-rf-quickpeek-empty">该节点尚未记录多版本历史</div>
          ) : (
            <div className="fl-rf-version-list">
              {versions.map((ver) => {
                const active = ver.id === activeVersionId;
                return (
                  <button
                    key={ver.id}
                    type="button"
                    className={active ? 'fl-rf-version-row is-active' : 'fl-rf-version-row'}
                    onClick={() => onSelectVersion(item.id, ver.id)}
                  >
                    <span
                      className="fl-rf-version-swatch"
                      style={{ background: ver.color || '#004369' }}
                    />
                    <span className="fl-rf-version-info">
                      <span className="fl-rf-version-label">{ver.label}</span>
                      <span className="fl-rf-version-time">
                        {ver.timestamp}
                        {active ? ' · 当前封面' : ''}
                      </span>
                    </span>
                    <span className="fl-rf-version-ext">{ver.ext.toUpperCase()}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
