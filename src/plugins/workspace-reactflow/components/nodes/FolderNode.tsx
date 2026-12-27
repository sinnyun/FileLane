import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  DEFAULT_WORKING_PANE_WIDTH,
  MAX_WORKING_PANE_WIDTH,
  MIN_MAIN_PANE_WIDTH,
  MIN_WORKING_PANE_WIDTH,
  clampWorkingPaneWidth,
  getWorkingToggleSize,
  readWorkingFiles,
  workingPath,
} from '../workingFiles';
import './WorkingFiles.css';
import { NodeResizer } from '@xyflow/react';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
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

function toRelPath(rootPath: string | null, absPath: string | null): string | null {
  if (!rootPath || !absPath) {
    return null;
  }
  const r = rootPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const f = absPath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (f.toLowerCase().startsWith(`${r.toLowerCase()}/`)) {
    return f.slice(r.length + 1);
  }
  return f;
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
  const intelRevision = useSyncExternalStore(
    actions.subscribeIntelligence,
    actions.getIntelligenceRevision,
    actions.getIntelligenceRevision,
  );
  const intelRootPath = actions.getIntelligenceRootPath();
  const intelView = useMemo(
    () => actions.getFolderIntelligenceView(item.sourcePath ?? null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [actions, item.sourcePath, intelRevision],
  );
  const viewMode: FolderViewMode = isFolderViewMode(item.metadata.viewMode)
    ? item.metadata.viewMode
    : 'grid';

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

  const workingOpen = item.metadata.workingOpen === true;
  const workingFiles = useMemo(() => readWorkingFiles(item.metadata.workingFiles), [item.metadata.workingFiles]);


  const hasAnyImages = useMemo(
    () =>
      lazyEntries.some((entry) => entry.kind === 'image') ||
      fullMaterializedChildren.some((child) => child.kind === 'image' && Boolean(child.sourcePath)) ||
      workingFiles.some((entry) => entry.kind === 'image'),
    [fullMaterializedChildren, lazyEntries, workingFiles],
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
    const seen = new Set(lazyItems.map((it) => it.sourcePath ? workingPath(it.sourcePath) : it.id));
    const merged = [...lazyItems];
    for (const extra of basePreviews) {
      const key = extra.sourcePath ? workingPath(extra.sourcePath) : extra.id;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(extra);
      }
    }
    return merged;
  }, [fullMaterializedChildren, isLazyDirectory, item.id, lazyEntries, lazyThumbMap]);

  const folderId = item.id;
  const workingResolved = useMemo(() => {
    if (!workingOpen || !workingFiles.length) {
      return {
        items: [] as CanvasItem[],
        missingEntries: [] as IndexedEntrySummary[],
        entryByItemId: new Map<string, IndexedEntrySummary>(),
      };
    }
    const byKey = new Map<string, CanvasItem>();
    for (const child of previewList) {
      if (child.sourcePath) {
        byKey.set(workingPath(child.sourcePath), child);
      }
      byKey.set(child.id, child);
    }
    const items: CanvasItem[] = [];
    const missingEntries: IndexedEntrySummary[] = [];
    const entryByItemId = new Map<string, IndexedEntrySummary>();
    for (const entry of workingFiles) {
      const matched =
        (entry.path ? byKey.get(workingPath(entry.path)) : byKey.get(entry.id)) ??
        (isLazyDirectory && entry.path
          ? indexedEntryToPreviewItem(entry, folderId, lazyThumbMap.get(entry.id) ?? null)
          : undefined);
      if (matched) {
        items.push(matched);
        entryByItemId.set(matched.id, entry);
      } else {
        missingEntries.push(entry);
      }
    }
    return { items, missingEntries, entryByItemId };
  }, [workingOpen, workingFiles, previewList, isLazyDirectory, folderId, lazyThumbMap]);

  const splitRef = useRef<HTMLDivElement | null>(null);
  const splitterCleanupRef = useRef<(() => void) | null>(null);
  const savedWorkingWidth = clampWorkingPaneWidth(item.metadata.workingWidth);
  const [liveWorkingWidth, setLiveWorkingWidth] = useState<number | null>(null);
  const [isSplitting, setIsSplitting] = useState(false);
  const effectiveWorkingWidth = liveWorkingWidth ?? savedWorkingWidth;

  useEffect(() => () => {
    splitterCleanupRef.current?.();
  }, []);

  const handleToggleWorking = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen === workingOpen) {
        return;
      }
      actions.resizeItem(
        item.id,
        item.position,
        getWorkingToggleSize(item.size, nextOpen, item.metadata),
      );
      actions.updateItemMetadata(item.id, { workingOpen: nextOpen });
    },
    [actions, item.id, item.metadata, item.position, item.size, workingOpen],
  );

  const removeWorkingEntry = useCallback(
    (entryId: string) => {
      actions.updateItemMetadata(item.id, {
        workingFiles: JSON.stringify(workingFiles.filter((e) => e.id !== entryId)),
      });
    },
    [actions, item.id, workingFiles],
  );

  const handleSplitterPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      splitterCleanupRef.current?.();

      const startX = event.clientX;
      const startWidth = effectiveWorkingWidth;
      const rect = splitRef.current?.getBoundingClientRect();
      const totalWidth = rect?.width ?? item.size.width;
      const maxWidth = Math.max(
        MIN_WORKING_PANE_WIDTH,
        Math.min(MAX_WORKING_PANE_WIDTH, Math.round(totalWidth - MIN_MAIN_PANE_WIDTH)),
      );
      let lastWidth = startWidth;
      setIsSplitting(true);

      const onMove = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - startX;
        const next = Math.max(MIN_WORKING_PANE_WIDTH, Math.min(maxWidth, Math.round(startWidth - dx)));
        lastWidth = next;
        setLiveWorkingWidth(next);
      };

      const finish = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', finish, true);
        splitterCleanupRef.current = null;
        setIsSplitting(false);
        setLiveWorkingWidth(null);
        if (lastWidth !== savedWorkingWidth) {
          actions.updateItemMetadata(item.id, { workingWidth: lastWidth });
        }
      };

      splitterCleanupRef.current = finish;
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
    },
    [actions, effectiveWorkingWidth, item.id, item.size.width, savedWorkingWidth],
  );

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
  // Skip while the split-column working pane is open so auto-tiering never fights split width.
  useEffect(() => {
    if (!countsReady || sizePolicy !== 'auto' || workingOpen) {
      return;
    }
    actions.applyFolderAutoSize(item.id, totalCount);
  }, [actions, countsReady, item.id, sizePolicy, totalCount, workingOpen]);

  const mainItems = useMemo(() => {
    if (!workingFiles.length) return previewList;
    const ids = new Set(workingFiles.filter((entry) => !entry.path).map((entry) => entry.id));
    const paths = new Set(workingFiles.map((entry) => workingPath(entry.path)).filter(Boolean));
    return previewList.filter(
      (child) => !ids.has(child.id) && !(child.sourcePath && paths.has(workingPath(child.sourcePath))),
    );
  }, [previewList, workingFiles]);
  const mainCount = totalCount - (previewList.length - mainItems.length);
  // Keep subfolders and files unified, applying S2 folding when active.
  const { heroChild, displayItems } = useMemo(() => {
    const hero =
      item.metadata.proportional === true
        ? mainItems.find((c) => !isFolderItem(c) && c.metadata.hero === true) ??
          mainItems.find((c) => c.kind === 'image') ??
          null
        : mainItems.find((c) => !isFolderItem(c) && c.metadata.hero === true) ?? null;
    const baseRest = hero ? mainItems.filter((c) => c.id !== hero.id) : mainItems;
    if (!intelView) {
      return { heroChild: hero, displayItems: baseRest };
    }
    const lensActive = Boolean(intelView.activeMaterialLens);
    if (!lensActive && intelView.hiddenRelPaths.size === 0) {
      return { heroChild: hero, displayItems: baseRest };
    }
    const visibleRest = baseRest.filter((child) => {
      if (isFolderItem(child)) {
        return true;
      }
      const rel = toRelPath(intelRootPath, child.sourcePath);
      if (lensActive) {
        return Boolean(rel && intelView.lensMatchedRelPaths.has(rel));
      }
      return !rel || !intelView.hiddenRelPaths.has(rel);
    });
    return { heroChild: hero, displayItems: visibleRest };
  }, [intelRootPath, intelView, item.metadata.proportional, mainItems]);

  const isLensDimmed = Boolean(
    intelView?.activeMaterialLens && intelView.lensMatchedRelPaths.size === 0,
  );

  // Dynamic count of items NOT currently shown in the folder node's visible area.
  const heroVisibleCount = heroChild ? 1 : 0;
  const shownCount =
    viewMode === 'grid' || viewMode === 'list'
      ? Math.min(totalCount, heroVisibleCount + viewportStats.visibleCount)
      : viewMode === 'stack'
        ? Math.min(totalCount, heroVisibleCount + Math.min(3, displayItems.length))
        : Math.min(totalCount, heroVisibleCount + displayItems.length);
  const notVisibleCount = Math.max(0, mainCount - shownCount);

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

  const handleChildDoubleClick = (child: CanvasItem, event: MouseEvent<HTMLElement>): void => {
    event.stopPropagation();
    if (isFolderItem(child)) {
      actions.openSubFolderNode(item.id, child);
    } else {
      actions.openLightbox(child);
    }
  };

  const renderWorkingRemoveButton = (entry: IndexedEntrySummary, label: string) => (
    <button
      type="button"
      className="fl-working-remove-btn nodrag nopan"
      title="完成修改，移出此栏"
      aria-label={`移出修改中 ${label}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        removeWorkingEntry(entry.id);
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      ✓
    </button>
  );

  const renderTile = (
    child: CanvasItem,
    extraClass = '',
    workingEntry?: IndexedEntrySummary,
  ) => {
    const isSubFolder = isFolderItem(child);
    const expanded = isChildExpanded(child);
    const badge = getFormatBadge(child);
    const childRel = !isSubFolder ? toRelPath(intelRootPath, child.sourcePath) : null;
    const foldedMembers = childRel ? intelView?.foldHiddenByPrimary.get(childRel) : undefined;
    const atlasGroup = childRel ? intelView?.atlasByCover.get(childRel) : undefined;
    const childStatus = childRel ? intelView?.fileStatusByRelPath.get(childRel) : undefined;
    const foldExpanded = childRel ? actions.isFoldGroupExpanded(childRel) : false;
    const isStacked =
      Boolean(childRel) &&
      !foldExpanded &&
      ((foldedMembers !== undefined && foldedMembers.length > 0) || atlasGroup !== undefined);
    const tileClass = [
      'fl-rf-folder-tile',
      isSubFolder ? 'fl-rf-folder-tile--folder' : '',
      expanded ? 'is-expanded' : '',
      isStacked ? 'is-stacked' : '',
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
        key={workingEntry ? `working-${workingEntry.id}` : child.id}
        className={tileClass}
        data-child-kind={child.kind}
        data-expanded={expanded ? 'true' : undefined}
        data-stacked={isStacked ? 'true' : undefined}
        title={title}
        onPointerDown={(event) => actions.startChildDrag(item.id, child, event)}
        onClick={(event) => {
          if (!isSubFolder && child.sourcePath) {
            event.stopPropagation();
            actions.inspectFileInLineage(child.sourcePath, false);
          }
        }}
        onDoubleClick={(event) => handleChildDoubleClick(child, event)}
      >
        <div className="fl-rf-folder-tile-thumb-wrap">
          {isStacked ? (
            <>
              <span className="fl-rf-tile-stack-layer fl-rf-tile-stack-layer--2" aria-hidden="true" />
              <span className="fl-rf-tile-stack-layer fl-rf-tile-stack-layer--1" aria-hidden="true" />
            </>
          ) : null}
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
          {childStatus?.needsReview ? (
            <span
              className="fl-rf-folder-tile-status fl-rf-folder-tile-status--review"
              title="上游或文件在发出后已修改，需复核"
            >
              复核
            </span>
          ) : childStatus?.delivered ? (
            <span
              className="fl-rf-folder-tile-status fl-rf-folder-tile-status--delivered"
              title="已记录发出"
            >
              已发
            </span>
          ) : null}
          {childRel && atlasGroup ? (
            <button
              type="button"
              className="fl-rf-folder-tile-atlas-btn nodrag nopan"
              title={foldExpanded ? '收起图集' : `速览连号图集（共 ${atlasGroup.count} 张）`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (foldExpanded) {
                  actions.toggleFoldGroup(childRel);
                } else {
                  const rect = e.currentTarget.getBoundingClientRect();
                  actions.openVersionPeek(
                    childRel,
                    atlasGroup.memberRelPaths,
                    `${atlasGroup.prefix} 图集`,
                    rect.right,
                    rect.top,
                  );
                }
              }}
            >
              {foldExpanded ? '收起' : `图集 ${atlasGroup.count}`}
            </button>
          ) : childRel && foldedMembers && foldedMembers.length > 0 ? (
            <button
              type="button"
              className="fl-rf-folder-tile-fold-btn nodrag nopan"
              title={foldExpanded ? '收起旧版本/备份' : `速览已折叠的 ${foldedMembers.length} 个关联文件`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (foldExpanded) {
                  actions.toggleFoldGroup(childRel);
                } else {
                  const rect = e.currentTarget.getBoundingClientRect();
                  actions.openVersionPeek(
                    childRel,
                    foldedMembers,
                    child.title,
                    rect.right,
                    rect.top,
                  );
                }
              }}
            >
              {foldExpanded ? '收起' : `×${foldedMembers.length + 1}`}
            </button>
          ) : null}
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
          {workingEntry ? renderWorkingRemoveButton(workingEntry, child.title) : null}
          </div>
        </div>
        <span className="fl-rf-folder-tile-name">{child.title}</span>
      </div>
    );
  };

  const renderListRow = (child: CanvasItem, workingEntry?: IndexedEntrySummary) => {
    const isSubFolder = isFolderItem(child);
    const expanded = isChildExpanded(child);
    const badge = getFormatBadge(child);
    return (
      <div
        key={workingEntry ? `working-${workingEntry.id}` : child.id}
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
        onClick={(event) => {
          if (!isSubFolder && child.sourcePath) {
            event.stopPropagation();
            actions.inspectFileInLineage(child.sourcePath, false);
          }
        }}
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
        {workingEntry ? renderWorkingRemoveButton(workingEntry, child.title) : null}
      </div>
    );
  };

  const renderCollectionView = (
    items: readonly CanvasItem[],
    countForStack: number,
    options?: {
      isWorking?: boolean;
      onViewportStats?: (stats: VirtualViewportStats) => void;
      onEnd?: () => void;
    },
  ) => {
    const isWorking = options?.isWorking === true;
    const resolveWorkingEntry = (child: CanvasItem) =>
      isWorking ? workingResolved.entryByItemId.get(child.id) : undefined;
    const keyPrefix = isWorking ? 'working-' : '';

    if (items.length === 0) {
      return null;
    }

    if (viewMode === 'list') {
      return (
        <VirtualScrollGrid
          items={items}
          columns={1}
          rowHeight={FOLDER_LIST_ROW_HEIGHT}
          gap={FOLDER_LIST_GAP}
          overscanRows={4}
          className="fl-rf-folder-list fl-rf-folder-list--virtual"
          getKey={(child) => `${keyPrefix}${child.id}`}
          onVisibleItemsChange={handleVisibleItemsChange}
          onViewportStatsChange={options?.onViewportStats}
          onEndReached={options?.onEnd}
          renderItem={(child) => renderListRow(child, resolveWorkingEntry(child))}
        />
      );
    }

    if (viewMode === 'stack') {
      return (
        <div
          className="fl-rf-folder-stack"
          title="点击旁展独立文件夹框"
          onClick={(event) => {
            event.stopPropagation();
            actions.toggleSideExpand(item.id);
          }}
        >
          {items.slice(0, 3).map((child, index) => {
            const workingEntry = resolveWorkingEntry(child);
            return (
              <div
                key={`${keyPrefix}${child.id}`}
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
                {workingEntry ? renderWorkingRemoveButton(workingEntry, child.title) : null}
              </div>
            );
          })}
          <span className="fl-rf-folder-stack-hint">点击旁展 ({countForStack})</span>
        </div>
      );
    }

    if (viewMode === 'free') {
      return (
        <div className="fl-rf-folder-free">
          {items.map((child, idx) =>
            renderTile(
              child,
              idx % 3 === 1
                ? 'fl-rf-folder-tile--free-tilt-a'
                : idx % 3 === 2
                  ? 'fl-rf-folder-tile--free-tilt-b'
                  : 'fl-rf-folder-tile--free-flat',
              resolveWorkingEntry(child),
            ),
          )}
        </div>
      );
    }

    if (viewMode === 'equal') {
      return (
        <div className="fl-rf-folder-equal">
          {items.map((child) =>
            renderTile(child, 'fl-rf-folder-tile--equal', resolveWorkingEntry(child)),
          )}
        </div>
      );
    }

    if (viewMode === 'masonry') {
      return (
        <div className="fl-rf-folder-masonry">
          {items.map((child, idx) =>
            renderTile(
              child,
              idx % 2 === 0 ? 'fl-rf-folder-tile--tall' : 'fl-rf-folder-tile--short',
              resolveWorkingEntry(child),
            ),
          )}
        </div>
      );
    }

    return (
      <VirtualScrollGrid
        items={items}
        columns={3}
        fixedItemWidth={FOLDER_TILE_SIZE}
        rowHeight={FOLDER_TILE_ROW_HEIGHT}
        gap={FOLDER_TILE_GAP}
        overscanRows={2}
        className="fl-rf-folder-grid fl-rf-folder-grid--virtual"
        getKey={(child) => `${keyPrefix}${child.id}`}
        onVisibleItemsChange={handleVisibleItemsChange}
        onViewportStatsChange={options?.onViewportStats}
        onEndReached={options?.onEnd}
        renderItem={(child) => renderTile(child, '', resolveWorkingEntry(child))}
      />
    );
  };

  return (
    <>
      <NodeResizer
        nodeId={item.id}
        isVisible={Boolean(selected) && !isItemLocked(item)}
        minWidth={workingOpen ? 300 : 160}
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
        className={workingOpen ? 'fl-rf-node--working-open' : undefined}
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
              title={`按直接条目数 (${totalCount} 项) 恢复自动分档尺寸 (${activeTier.width}×${activeTier.height})`}
              aria-label={`适应内容大小 ${item.title}`}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleFitToContent}
            >
              适应内容大小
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
        <div ref={splitRef} className="fl-rf-folder-split">
        <div className={isLensDimmed ? 'fl-rf-folder-body is-lens-dimmed' : 'fl-rf-folder-body'}>
          <div className="fl-rf-folder-header">
            <span className="fl-rf-folder-icon">
              <FolderIcon size={15} />
            </span>
            <span className="fl-rf-folder-title" title={item.sourcePath || item.title}>
              {item.title}
            </span>
            {intelView && intelView.stage !== 'other' && item.sourcePath ? (
              <button
                type="button"
                className={`fl-rf-folder-role-pill fl-rf-folder-role-pill--${intelView.policy} nodrag nopan`}
                title={`角色：${intelView.stageLabel} · 策略：${intelView.policyLabel}（点击修改）`}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  actions.openFolderRuleModal(item.sourcePath!, item.title);
                }}
              >
                {intelView.policy === 'ignore'
                  ? `${intelView.stageLabel}·不推断`
                  : intelView.stageLabel}
              </button>
            ) : null}
            {intelView && intelView.crossDirPairCount > 0 ? (
              <button
                type="button"
                className="fl-rf-folder-pairs-pill nodrag nopan"
                title={`与其它目录存在 ${intelView.crossDirPairCount} 对文件关联（点击打开下方演化面板）`}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  actions.openLineagePanel();
                }}
              >
                {intelView.crossDirPairCount}对
              </button>
            ) : null}
            {totalCount > 0 ? (
              <span
                className="fl-rf-folder-count"
                title={
                  intelView && intelView.hiddenCount > 0
                    ? `精简视图显示 ${intelView.visibleCount} / ${totalCount} 项（已折叠 ${intelView.hiddenCount} 项）`
                    : recursiveTotal > totalCount
                      ? `当前层 ${totalCount} 项（含子目录共 ${recursiveTotal} 项）`
                      : `${totalCount} 个子项`
                }
              >
                {intelView?.activeMaterialLens
                  ? `透镜 ${intelView.lensMatchedRelPaths.size}/${totalCount}`
                  : intelView && intelView.hiddenCount > 0
                    ? `${Math.max(0, totalCount - intelView.hiddenCount)}/${totalCount}`
                    : recursiveTotal > totalCount
                      ? `${totalCount}/${recursiveTotal}`
                      : totalCount}
              </span>
            ) : null}
            <div className="fl-rf-folder-header-actions nodrag nopan">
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

          {mainCount === 0 || previewList.length === 0 ? (
            <div className="fl-rf-folder-empty">
              {lazyLoading ? (
                <span>正在读取当前目录…</span>
              ) : previewList.length > 0 ? (
                <span>文件均在“修改中”</span>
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
              {renderCollectionView(displayItems, mainCount, {
                onViewportStats: handleViewportStatsChange,
                onEnd: loadMore,
              })}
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
            mainCount > 20 ? (
            <div className="fl-rf-folder-more is-at-end">
              已到底 · 共 {mainCount} 项
            </div>
          ) : null}
        </div>

        {workingOpen ? (
          <>
            <div
              className={
                isSplitting
                  ? 'fl-working-splitter is-dragging nodrag nopan'
                  : 'fl-working-splitter nodrag nopan'
              }
              role="separator"
              aria-orientation="vertical"
              aria-label="调整修改中分栏宽度"
              title="拖动调整分栏宽度，双击恢复默认"
              onPointerDown={handleSplitterPointerDown}
              onDoubleClick={(event) => {
                event.stopPropagation();
                actions.updateItemMetadata(item.id, { workingWidth: DEFAULT_WORKING_PANE_WIDTH });
              }}
            />
            <aside
              className="fl-working"
              data-working-folder={item.id}
              data-open="true"
              style={{ '--fl-working-pane-width': `${effectiveWorkingWidth}px` } as CSSProperties}
            >
              <div className="fl-working-header">
                <span className="fl-working-dot" aria-hidden="true" />
                <span className="fl-rf-folder-title">修改中</span>
                {workingFiles.length > 0 ? (
                  <span className="fl-rf-folder-count" title={`共 ${workingFiles.length} 个修改中文件`}>
                    {workingFiles.length}
                  </span>
                ) : null}
                <div className="fl-rf-folder-header-actions nodrag nopan">
                  <button
                    type="button"
                    className="fl-rf-folder-mode-btn"
                    aria-expanded="true"
                    title="收起修改中分栏"
                    aria-label="收起修改中"
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      stopNodeEvent(event);
                      handleToggleWorking(false);
                    }}
                  >
                    收起
                  </button>
                </div>
              </div>

              {workingFiles.length === 0 ? (
                <div className="fl-rf-folder-empty">
                  <span>将左侧文件拖到这里</span>
                </div>
              ) : (
                <div className="fl-rf-folder-content nodrag nowheel">
                  {renderCollectionView(workingResolved.items, workingFiles.length, {
                    isWorking: true,
                  })}
                  {workingResolved.missingEntries.length > 0 ? (
                    <div className="fl-rf-folder-list">
                      {workingResolved.missingEntries.map((entry) => (
                        <div
                          key={`working-missing-${entry.id}`}
                          className="fl-rf-folder-list-row fl-working-missing-item"
                          title="文件已不在此文件夹"
                        >
                          <span className="fl-rf-folder-list-thumb">
                            <span
                              className={`fl-rf-folder-tile-icon fl-rf-folder-tile-icon--${entry.kind}`}
                            >
                              <NodeKindIcon kind={entry.kind} size={12} />
                            </span>
                          </span>
                          <span className="fl-rf-folder-list-name">{entry.name}</span>
                          {renderWorkingRemoveButton(entry, entry.name)}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </aside>
          </>
        ) : (
          <button
            type="button"
            className="fl-working-rail nodrag nopan"
            data-working-folder={item.id}
            data-open="false"
            aria-expanded="false"
            title="展开修改中分栏，也可直接拖入本文件夹的文件"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              stopNodeEvent(event);
              handleToggleWorking(true);
            }}
          >
            <span className="fl-working-dot" aria-hidden="true" />
            <span className="fl-working-rail-label">修改中</span>
            {workingFiles.length > 0 ? (
              <span className="fl-working-rail-count">{workingFiles.length}</span>
            ) : null}
          </button>
        )}
        </div>
      </BaseCanvasNode>
    </>
  );
});
