import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
} from 'react';
import { NodeResizer } from '@xyflow/react';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import GridIcon from 'kubai-icons-react/line/icons/grid';
import LayersIcon from 'kubai-icons-react/line/icons/layers';
import ListIcon from 'kubai-icons-react/line/icons/list';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import {
  getDirectoryTier,
  readDirectorySizePolicy,
} from '../../logic/directorySize';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { VirtualScrollGrid, type VirtualViewportStats } from '../VirtualScrollGrid';
import { BaseCanvasNode, NodeKindIcon } from './BaseCanvasNode';
import {
  getFormatBadge,
  indexedEntryToPreviewItem,
  isItemLocked,
  stopNodeEvent,
} from './helpers';

export type FolderViewMode = 'grid' | 'free' | 'stack' | 'list' | 'equal' | 'masonry';

const FOLDER_TILE_SIZE = 84;
const FOLDER_TILE_ROW_HEIGHT = 92;
const FOLDER_TILE_GAP = 8;
const FOLDER_LIST_ROW_HEIGHT = 26;
const FOLDER_LIST_GAP = 3;
const LAZY_PAGE_SIZE = 60;

const VIEW_MODES: ReadonlyArray<{ id: FolderViewMode; label: string; title: string }> = [
  { id: 'grid', label: '网格', title: '网格视图（固定方格 / 虚拟滚动）' },
  { id: 'free', label: '自由', title: '自由散落视图' },
  { id: 'stack', label: '堆叠', title: '堆叠视图（悬停扇形 / 点击旁展）' },
  { id: 'list', label: '列表', title: '列表视图（紧凑清单 / 虚拟滚动）' },
  { id: 'equal', label: '等高', title: '等高视图（自适应行）' },
  { id: 'masonry', label: '瀑布', title: '瀑布流视图' },
];

function isFolderViewMode(val: unknown): val is FolderViewMode {
  return (
    val === 'grid' ||
    val === 'free' ||
    val === 'stack' ||
    val === 'list' ||
    val === 'equal' ||
    val === 'masonry'
  );
}

function isFolderItem(item: CanvasItem): boolean {
  return item.kind === 'folder' || item.kind === 'group';
}

const EMPTY_THUMB_MAP: ReadonlyMap<string, string> = new Map();

export interface FolderNodeProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
  childCount?: number;
  childPreviews?: CanvasItem[];
  expandedChildKeys?: string[];
}

/**
 * Unified FolderBrowseFrame extending BaseCanvasNode:
 * - Renders direct subfolders and files uniformly as fixed-size square cards
 * - Resizing the node adjusts the internal virtualized display area dynamically
 * - Virtualized scrolling covers ALL items (paginated `fs:list-children` for lazy
 *   directories, full child list for materialized folders)
 * - Accurate dynamic "还有 N 项未显示" reflecting what currently fits inside the
 *   resized viewport
 * - Double-clicking a subfolder spawns/connects a child FolderNode directly to
 *   the right in a collision-avoiding flowchart layout
 * - Pointer-event drag-out creates an independent node on the canvas while
 *   preserving the original inside the folder
 */
export const FolderNode = memo(function FolderNode({
  item,
  selected,
  lineageRole,
  childCount,
  childPreviews,
  expandedChildKeys,
}: FolderNodeProps) {
  const actions = useWorkspaceActions();
  const initialMode: FolderViewMode = isFolderViewMode(item.metadata.viewMode)
    ? item.metadata.viewMode
    : 'grid';
  const [viewMode, setViewMode] = useState<FolderViewMode>(initialMode);

  const isLazyDirectory = item.metadata.lazyDirectory === true && Boolean(item.sourcePath);
  const isExpandedSubfolder = item.metadata.expandedSubfolder === true;
  const scanRevision =
    typeof item.metadata.scanRevision === 'number' ? item.metadata.scanRevision : 0;
  const indexedTotalHint =
    typeof item.metadata.indexedCount === 'number' ? item.metadata.indexedCount : 0;

  const folderTitleRef = useRef(item.title);
  useEffect(() => {
    folderTitleRef.current = item.title;
  }, [item.title]);

  const activeBrowsePath = isLazyDirectory ? (item.sourcePath ?? '') : '';
  const requestKey = activeBrowsePath ? `${activeBrowsePath}::${scanRevision}` : '';
  const [lazyState, setLazyState] = useState<{
    requestKey: string;
    entries: IndexedEntrySummary[];
    totalCount: number;
    recursiveCount: number;
  }>({
    requestKey: '',
    entries: [],
    totalCount: 0,
    recursiveCount: 0,
  });
  const [loadingMore, setLoadingMore] = useState(false);

  // Lazily fetch the initial page; additional pages load seamlessly as the user scrolls.
  useEffect(() => {
    if (!requestKey || !activeBrowsePath) {
      return;
    }
    let cancelled = false;
    void actions
      .listFolderChildren(activeBrowsePath, 0, LAZY_PAGE_SIZE)
      .then((page) => {
        if (cancelled) {
          return;
        }
        setLazyState({
          requestKey,
          entries: page.entries,
          totalCount: page.totalCount,
          recursiveCount: page.totalRecursiveCount,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLazyState({
            requestKey,
            entries: [],
            totalCount: 0,
            recursiveCount: 0,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [actions, activeBrowsePath, requestKey]);

  const lazyMatched = Boolean(requestKey) && lazyState.requestKey === requestKey;
  const lazyEntries = useMemo(
    () => (lazyMatched ? lazyState.entries : []),
    [lazyMatched, lazyState.entries],
  );
  const lazyTotalCount = lazyMatched ? lazyState.totalCount : 0;
  const lazyRecursiveCount = lazyMatched ? lazyState.recursiveCount : 0;
  const lazyLoading = Boolean(requestKey) && !lazyMatched;

  const loadMore = useCallback(() => {
    if (
      !isLazyDirectory ||
      !requestKey ||
      !activeBrowsePath ||
      loadingMore ||
      !lazyMatched ||
      lazyEntries.length >= lazyTotalCount
    ) {
      return;
    }
    setLoadingMore(true);
    void actions
      .listFolderChildren(activeBrowsePath, lazyEntries.length, LAZY_PAGE_SIZE)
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
            totalCount: page.totalCount,
            recursiveCount: page.totalRecursiveCount,
          };
        });
        setLoadingMore(false);
      })
      .catch(() => {
        setLoadingMore(false);
      });
  }, [
    actions,
    activeBrowsePath,
    isLazyDirectory,
    lazyEntries.length,
    lazyMatched,
    lazyTotalCount,
    loadingMore,
    requestKey,
  ]);

  // For large materialized virtual folders (> MAX_FOLDER_CARD_PREVIEWS), pull
  // the full direct children list into the virtualized scroller so every item
  // is scrollable and interactive inside the folder node.
  const fullMaterializedChildren = useMemo<CanvasItem[]>(() => {
    const previews = childPreviews ?? [];
    if (isLazyDirectory) {
      return previews;
    }
    if ((childCount ?? 0) <= previews.length) {
      return previews;
    }
    const direct = actions.getChildItems(item.id);
    if (direct.length <= previews.length) {
      return previews;
    }
    const seen = new Set(previews.map((c) => c.id));
    const merged = [...previews];
    for (const child of direct) {
      if (!seen.has(child.id)) {
        seen.add(child.id);
        merged.push(child);
      }
    }
    return merged;
  }, [actions, childCount, childPreviews, isLazyDirectory, item.id]);

  const hasAnyImages = useMemo(
    () =>
      lazyEntries.some((entry) => entry.kind === 'image') ||
      fullMaterializedChildren.some((child) => child.kind === 'image' && Boolean(child.sourcePath)),
    [fullMaterializedChildren, lazyEntries],
  );

  // Subscribe to lazy thumbnail updates for both lazy and materialized image previews.
  const lazyThumbMap = useSyncExternalStore(
    (listener) => (hasAnyImages ? actions.subscribeLazyThumbs(listener) : () => {}),
    () => (hasAnyImages ? actions.getLazyThumbMap() : EMPTY_THUMB_MAP),
    () => EMPTY_THUMB_MAP,
  );

  const previewList = useMemo<CanvasItem[]>(() => {
    const basePreviews = fullMaterializedChildren.map((child) => {
      if (child.kind === 'image' && !child.displayUrl) {
        const cachedUrl = lazyThumbMap.get(child.id);
        if (cachedUrl) {
          return { ...child, displayUrl: cachedUrl, loadedLod: 'lod1' as const };
        }
      }
      return child;
    });
    if (!isLazyDirectory) {
      return basePreviews;
    }
    const lazyItems = lazyEntries.map((entry) =>
      indexedEntryToPreviewItem(entry, item.id, lazyThumbMap.get(entry.id) ?? null),
    );
    if (basePreviews.length === 0) {
      return lazyItems;
    }
    const seen = new Set(lazyItems.map((it) => it.sourcePath ?? it.id));
    const merged = [...lazyItems];
    for (const extra of basePreviews) {
      const key = extra.sourcePath ?? extra.id;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(extra);
      }
    }
    return merged;
  }, [fullMaterializedChildren, isLazyDirectory, item.id, lazyEntries, lazyThumbMap]);

  const lazyEntryByIdRef = useRef<Map<string, IndexedEntrySummary>>(new Map());
  useEffect(() => {
    const map = new Map<string, IndexedEntrySummary>();
    for (const entry of lazyEntries) {
      map.set(entry.id, entry);
    }
    lazyEntryByIdRef.current = map;
  }, [lazyEntries]);

  // Request thumbnails strictly for currently visible items reported by the virtual scroller.
  const handleVisibleItemsChange = useCallback(
    (visible: readonly CanvasItem[]) => {
      const needed: IndexedEntrySummary[] = [];
      for (const child of visible) {
        if (child.kind !== 'image' || child.displayUrl) {
          continue;
        }
        const lazyEntry = lazyEntryByIdRef.current.get(child.id);
        if (lazyEntry) {
          needed.push(lazyEntry);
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
      if (needed.length > 0) {
        actions.requestFolderThumbnails(needed, folderTitleRef.current);
      }
    },
    [actions],
  );

  // Track how many items currently fit inside the resized folder viewport.
  const [viewportStats, setViewportStats] = useState<VirtualViewportStats>({
    columns: 3,
    visibleCount: 0,
    loadedCount: 0,
    remaining: 0,
    atEnd: true,
  });
  const handleViewportStatsChange = useCallback((stats: VirtualViewportStats) => {
    setViewportStats((prev) =>
      prev.columns === stats.columns &&
      prev.visibleCount === stats.visibleCount &&
      prev.loadedCount === stats.loadedCount &&
      prev.remaining === stats.remaining &&
      prev.atEnd === stats.atEnd
        ? prev
        : stats,
    );
  }, []);

  const totalCount = isLazyDirectory
    ? Math.max(lazyTotalCount, previewList.length)
    : Math.max(childCount ?? 0, previewList.length);
  const recursiveTotal = isLazyDirectory ? Math.max(lazyRecursiveCount, indexedTotalHint) : 0;
  const sizePolicy = readDirectorySizePolicy(item.metadata);
  const activeTier = useMemo(() => getDirectoryTier(totalCount), [totalCount]);
  const countsReady = !isLazyDirectory || lazyMatched;

  // Automatically fit folder card to tier size whenever sizePolicy === 'auto'.
  useEffect(() => {
    if (!countsReady || sizePolicy !== 'auto') {
      return;
    }
    actions.applyFolderAutoSize(item.id, totalCount);
  }, [actions, countsReady, item.id, sizePolicy, totalCount]);

  // Keep subfolders and files unified in the exact same card list.
  const { heroChild, displayItems } = useMemo(() => {
    const hero =
      item.metadata.proportional === true
        ? previewList.find((c) => !isFolderItem(c) && c.metadata.hero === true) ??
          previewList.find((c) => c.kind === 'image') ??
          null
        : previewList.find((c) => !isFolderItem(c) && c.metadata.hero === true) ?? null;
    const rest = hero ? previewList.filter((c) => c.id !== hero.id) : previewList;
    return { heroChild: hero, displayItems: rest };
  }, [item.metadata.proportional, previewList]);

  // Dynamic count of items NOT currently shown in the folder node's visible area.
  const heroVisibleCount = heroChild ? 1 : 0;
  const shownCount =
    viewMode === 'grid' || viewMode === 'list'
      ? Math.min(totalCount, heroVisibleCount + viewportStats.visibleCount)
      : viewMode === 'stack'
        ? Math.min(totalCount, heroVisibleCount + Math.min(3, displayItems.length))
        : Math.min(totalCount, heroVisibleCount + displayItems.length);
  const notVisibleCount = Math.max(0, totalCount - shownCount);

  const expandedKeySet = useMemo(() => new Set(expandedChildKeys ?? []), [expandedChildKeys]);

  const isChildExpanded = (child: CanvasItem): boolean =>
    isFolderItem(child) &&
    (expandedKeySet.has(child.id) ||
      (Boolean(child.sourcePath) && expandedKeySet.has(child.sourcePath!)));

  const isFocused = actions.focusedContainerId === item.id;

  const handleToggleFocus = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    if (isFocused) {
      actions.exitFocus();
    } else {
      actions.focusContainer(item.id);
    }
  };

  const handleQuickPeek = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    const rect = event.currentTarget.getBoundingClientRect();
    actions.openQuickPeek({
      itemId: item.id,
      mode: 'folder',
      anchorX: rect.right + 10,
      anchorY: rect.top,
    });
  };

  const handleSideExpand = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.toggleSideExpand(item.id);
  };

  const handleCollapseBranch = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.collapseSubFolderNode(item.id);
  };

  const handleFitToContent = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.fitFolderToContent(item.id, totalCount);
  };

  const handleSwitchView = (mode: FolderViewMode, event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    setViewMode(mode);
    actions.updateItemMetadata(item.id, { viewMode: mode });
  };

  const handleChildDoubleClick = (child: CanvasItem, event: MouseEvent<HTMLElement>): void => {
    event.stopPropagation();
    if (isFolderItem(child)) {
      actions.openSubFolderNode(item.id, child);
    } else {
      actions.openLightbox(child);
    }
  };

  const renderTile = (child: CanvasItem, extraClass = '') => {
    const isSubFolder = isFolderItem(child);
    const expanded = isChildExpanded(child);
    const badge = getFormatBadge(child);
    const tileClass = [
      'fl-rf-folder-tile',
      isSubFolder ? 'fl-rf-folder-tile--folder' : '',
      expanded ? 'is-expanded' : '',
      extraClass,
    ]
      .filter(Boolean)
      .join(' ');
    const title = isSubFolder
      ? expanded
        ? `${child.title}（已在右侧展开，双击定位）`
        : `${child.title}（双击在右侧展开子文件夹节点）`
      : `${child.title}（拖出至画布创建独立引用，双击预览）`;

    return (
      <div
        key={child.id}
        className={tileClass}
        data-child-kind={child.kind}
        data-expanded={expanded ? 'true' : undefined}
        title={title}
        onPointerDown={(event) => actions.startChildDrag(item.id, child, event)}
        onDoubleClick={(event) => handleChildDoubleClick(child, event)}
      >
        <div className="fl-rf-folder-tile-thumb">
          {child.kind === 'image' && child.displayUrl ? (
            <img
              src={child.displayUrl}
              alt={child.title}
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ) : (
            <span className={`fl-rf-folder-tile-icon fl-rf-folder-tile-icon--${child.kind}`}>
              <NodeKindIcon kind={child.kind} size={16} />
            </span>
          )}
          {badge ? (
            <span
              className="fl-rf-folder-tile-badge"
              style={{ background: badge.bg, color: badge.fg }}
            >
              {badge.label}
            </span>
          ) : expanded ? (
            <span className="fl-rf-folder-tile-badge fl-rf-folder-tile-badge--expanded">
              已展开
            </span>
          ) : null}
        </div>
        <span className="fl-rf-folder-tile-name">{child.title}</span>
      </div>
    );
  };

  const renderListRow = (child: CanvasItem) => {
    const isSubFolder = isFolderItem(child);
    const expanded = isChildExpanded(child);
    const badge = getFormatBadge(child);
    return (
      <div
        key={child.id}
        className={expanded ? 'fl-rf-folder-list-row is-expanded' : 'fl-rf-folder-list-row'}
        data-child-kind={child.kind}
        data-expanded={expanded ? 'true' : undefined}
        title={
          isSubFolder
            ? expanded
              ? `${child.title}（已在右侧展开，双击定位）`
              : `${child.title}（双击在右侧展开子文件夹节点）`
            : `${child.title}（拖出创建引用，双击预览）`
        }
        onPointerDown={(event) => actions.startChildDrag(item.id, child, event)}
        onDoubleClick={(event) => handleChildDoubleClick(child, event)}
      >
        <span className="fl-rf-folder-list-thumb">
          {child.kind === 'image' && child.displayUrl ? (
            <img
              src={child.displayUrl}
              alt={child.title}
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ) : (
            <span className={`fl-rf-folder-tile-icon fl-rf-folder-tile-icon--${child.kind}`}>
              <NodeKindIcon kind={child.kind} size={12} />
            </span>
          )}
        </span>
        <span className="fl-rf-folder-list-name">{child.title}</span>
        {badge ? (
          <span
            className="fl-rf-folder-list-badge"
            style={{ background: badge.bg, color: badge.fg }}
          >
            {badge.label}
          </span>
        ) : expanded ? (
          <span className="fl-rf-folder-list-badge fl-rf-folder-tile-badge--expanded">
            已展开
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <NodeResizer
        nodeId={item.id}
        isVisible={Boolean(selected) && !isItemLocked(item)}
        minWidth={160}
        minHeight={100}
        lineClassName="fl-rf-folder-resizer-line"
        handleClassName="fl-rf-folder-resizer-handle"
        onResizeEnd={(_event, params) => {
          actions.resizeItem(
            item.id,
            { x: params.x, y: params.y },
            { width: params.width, height: params.height },
          );
        }}
      />
      <BaseCanvasNode
        item={item}
        selected={selected}
        lineageRole={lineageRole}
        showFormatBadge={false}
        toolbarActions={
          <>
            <button
              type="button"
              className="fl-rf-toolbar-btn"
              title={isFocused ? '退出聚焦' : '聚焦此文件夹（其余退后）'}
              aria-label={isFocused ? `退出聚焦 ${item.title}` : `聚焦 ${item.title}`}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleToggleFocus}
            >
              {isFocused ? '退出聚焦' : '聚焦'}
            </button>
            <button
              type="button"
              className="fl-rf-toolbar-btn"
              title="悬浮速览"
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleQuickPeek}
            >
              速览
            </button>
            <button
              type="button"
              className="fl-rf-toolbar-btn"
              title={`按直接条目数 (${totalCount} 项) 恢复自动分档尺寸 (${activeTier.width}×${activeTier.height})`}
              aria-label={`适应内容大小 ${item.title}`}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleFitToContent}
            >
              适应内容大小
            </button>
            <button
              type="button"
              className="fl-rf-toolbar-btn"
              title="在右侧旁展独立文件夹框"
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleSideExpand}
            >
              旁展
            </button>
            {isExpandedSubfolder ? (
              <button
                type="button"
                className="fl-rf-toolbar-btn fl-rf-toolbar-btn--collapse"
                title="收起并关闭此子文件夹节点"
                aria-label={`收起 ${item.title}`}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={handleCollapseBranch}
              >
                收起
              </button>
            ) : null}
          </>
        }
      >
        <div className="fl-rf-folder-body">
          <div className="fl-rf-folder-header">
            <span className="fl-rf-folder-icon">
              <FolderIcon size={15} />
            </span>
            <span className="fl-rf-folder-title" title={item.sourcePath || item.title}>
              {item.title}
            </span>
            {totalCount > 0 ? (
              <span
                className="fl-rf-folder-count"
                title={
                  recursiveTotal > totalCount
                    ? `当前层 ${totalCount} 项（含子目录共 ${recursiveTotal} 项）`
                    : `${totalCount} 个子项`
                }
              >
                {recursiveTotal > totalCount ? `${totalCount}/${recursiveTotal}` : totalCount}
              </span>
            ) : null}
            {sizePolicy !== 'preserve' ? (
              <span
                className={
                  sizePolicy === 'auto'
                    ? 'fl-rf-folder-policy-pill is-auto'
                    : 'fl-rf-folder-policy-pill'
                }
                title={
                  sizePolicy === 'auto'
                    ? `自动尺寸：${activeTier.columns}×${activeTier.rows} 档 (${activeTier.width}×${activeTier.height})`
                    : '手动尺寸：右键或浮动条可点「适应内容大小」恢复自动'
                }
              >
                {sizePolicy === 'auto' ? '自动' : '手动'}
              </span>
            ) : null}

            <div className="fl-rf-folder-header-actions nodrag nopan">
              <button
                type="button"
                className="fl-rf-folder-mode-btn"
                title="悬浮速览"
                aria-label="悬浮速览"
                onMouseDown={(event) => event.stopPropagation()}
                onClick={handleQuickPeek}
              >
                速览
              </button>
              <button
                type="button"
                className={isFocused ? 'fl-rf-folder-mode-btn is-active' : 'fl-rf-folder-mode-btn'}
                title={isFocused ? '退出聚焦' : '聚焦'}
                aria-label={isFocused ? '退出聚焦' : '聚焦'}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={handleToggleFocus}
              >
                {isFocused ? '退出' : '聚焦'}
              </button>
            </div>
          </div>

          {previewList.length > 0 ? (
            <div className="fl-rf-folder-modes-bar nodrag nopan" role="group" aria-label="文件夹视图模式">
              {VIEW_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={
                    viewMode === m.id ? 'fl-rf-folder-mode-pill is-active' : 'fl-rf-folder-mode-pill'
                  }
                  title={m.title}
                  aria-label={`${m.label}视图`}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => handleSwitchView(m.id, event)}
                >
                  {m.id === 'grid' ? <GridIcon size={10} /> : null}
                  {m.id === 'list' ? <ListIcon size={10} /> : null}
                  {m.id === 'stack' ? <LayersIcon size={10} /> : null}
                  <span>{m.label}</span>
                </button>
              ))}
            </div>
          ) : null}

          {previewList.length === 0 ? (
            <div className="fl-rf-folder-empty">
              {lazyLoading ? (
                <span>正在读取当前目录…</span>
              ) : item.sourcePath ? (
                <span className="truncate" title={item.sourcePath}>
                  {item.sourcePath}
                </span>
              ) : (
                <span>暂无文件</span>
              )}
            </div>
          ) : (
            <div className="fl-rf-folder-content nodrag nowheel">
              {/* Proportional Hero Asset */}
              {heroChild ? (
                <div className="fl-rf-folder-hero">
                  {renderTile(heroChild, 'fl-rf-folder-tile--hero')}
                </div>
              ) : null}

              {/* Unified Virtualized Cards Area (files + subfolders rendered identically) */}
              {displayItems.length > 0 ? (
                viewMode === 'list' ? (
                  <VirtualScrollGrid
                    items={displayItems}
                    columns={1}
                    rowHeight={FOLDER_LIST_ROW_HEIGHT}
                    gap={FOLDER_LIST_GAP}
                    overscanRows={4}
                    className="fl-rf-folder-list fl-rf-folder-list--virtual"
                    getKey={(child) => child.id}
                    onVisibleItemsChange={handleVisibleItemsChange}
                    onViewportStatsChange={handleViewportStatsChange}
                    onEndReached={loadMore}
                    renderItem={renderListRow}
                  />
                ) : viewMode === 'stack' ? (
                  <div
                    className="fl-rf-folder-stack"
                    title="点击旁展独立文件夹框"
                    onClick={(event) => {
                      event.stopPropagation();
                      actions.toggleSideExpand(item.id);
                    }}
                  >
                    {displayItems.slice(0, 3).map((child, index) => (
                      <div
                        key={child.id}
                        className={`fl-rf-folder-stack-card fl-rf-folder-stack-card--${index}`}
                        data-child-kind={child.kind}
                        title={
                          isFolderItem(child)
                            ? `${child.title}（双击在右侧展开子文件夹节点）`
                            : `${child.title}（拖出创建引用 / 点击旁展）`
                        }
                        onPointerDown={(event) => actions.startChildDrag(item.id, child, event)}
                        onDoubleClick={(event) => handleChildDoubleClick(child, event)}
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
                          <div className="fl-rf-folder-stack-placeholder">
                            <span
                              className={`fl-rf-folder-tile-icon fl-rf-folder-tile-icon--${child.kind}`}
                            >
                              <NodeKindIcon kind={child.kind} size={20} />
                            </span>
                            <span className="fl-rf-folder-tile-name">{child.title}</span>
                          </div>
                        )}
                      </div>
                    ))}
                    <span className="fl-rf-folder-stack-hint">点击旁展 ({totalCount})</span>
                  </div>
                ) : viewMode === 'free' ? (
                  <div className="fl-rf-folder-free">
                    {displayItems.map((child, idx) =>
                      renderTile(
                        child,
                        idx % 3 === 1
                          ? 'fl-rf-folder-tile--free-tilt-a'
                          : idx % 3 === 2
                            ? 'fl-rf-folder-tile--free-tilt-b'
                            : 'fl-rf-folder-tile--free-flat',
                      ),
                    )}
                  </div>
                ) : viewMode === 'equal' ? (
                  <div className="fl-rf-folder-equal">
                    {displayItems.map((child) => renderTile(child, 'fl-rf-folder-tile--equal'))}
                  </div>
                ) : viewMode === 'masonry' ? (
                  <div className="fl-rf-folder-masonry">
                    {displayItems.map((child, idx) =>
                      renderTile(
                        child,
                        idx % 2 === 0 ? 'fl-rf-folder-tile--tall' : 'fl-rf-folder-tile--short',
                      ),
                    )}
                  </div>
                ) : (
                  <VirtualScrollGrid
                    items={displayItems}
                    columns={3}
                    fixedItemWidth={FOLDER_TILE_SIZE}
                    rowHeight={FOLDER_TILE_ROW_HEIGHT}
                    gap={FOLDER_TILE_GAP}
                    overscanRows={2}
                    className="fl-rf-folder-grid fl-rf-folder-grid--virtual"
                    getKey={(child) => child.id}
                    onVisibleItemsChange={handleVisibleItemsChange}
                    onViewportStatsChange={handleViewportStatsChange}
                    onEndReached={loadMore}
                    renderItem={(child) => renderTile(child)}
                  />
                )
              ) : null}
            </div>
          )}

          {notVisibleCount > 0 ? (
            <button
              type="button"
              className="fl-rf-folder-more fl-rf-folder-more-btn nodrag nopan"
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleSideExpand}
              title="在文件夹内滚动可查看全部内容，或点击旁展抽屉浏览"
            >
              {loadingMore
                ? '正在加载更多…'
                : `当前视野外还有 ${notVisibleCount} 项 · 滚动或旁展浏览`}
            </button>
          ) : (viewMode === 'grid' || viewMode === 'list') &&
            (activeTier.scrolls || viewportStats.atEnd) &&
            totalCount > 20 ? (
            <div className="fl-rf-folder-more is-at-end">
              已到底 · 共 {totalCount} 项
            </div>
          ) : null}
        </div>
      </BaseCanvasNode>
    </>
  );
});
