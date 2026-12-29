import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { NodeResizer } from '@xyflow/react';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import {
  getDirectoryTier,
  readDirectorySizePolicy,
} from '../../logic/directorySize';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { VirtualScrollGrid, type VirtualViewportStats } from '@shared/VirtualScrollGrid';
import { BaseCanvasNode, NodeKindIcon } from './BaseCanvasNode';
import { FileThumbFallback } from '@core/file-browser/components/FileThumbFallback';
import { FileCoverFlow } from '@shared/FileCoverFlow';
import { FileProgress } from './FileProgress';
import { FolderReferenceMarker } from './FolderReferenceMarker';
import { folderReferenceMarker } from '../../logic/folderReferenceMarker';
import { useFolderGrid } from '../useFolderGrid';
import { bindFolderWheel } from '../folderWheelRouting';
import { bindFolderBlankDragGuard, isBlankFolderDragHit } from '../folderBlankDrag';
import { applyGridOrder, fileKey, physicalFile, readGridOrder } from '../../logic/folderGrid';
import { WorkbenchPaneMenu } from './WorkbenchPaneMenu';
import { FolderGridSizeSlider } from './FolderGridSizeSlider';
import { FOLDER_GRID_SIZE_KEY, readFolderGridSize, folderGridMetrics } from '../../logic/folderGridSize';
import {
  getFormatBadge,
  indexedEntryToPreviewItem,
  isItemLocked,
  stopNodeEvent,
} from './helpers';

function previewKey(child: CanvasItem) {
  return child.sourcePath ? child.sourcePath.replaceAll('\\', '/').toLowerCase() : child.id;
}

export type FolderViewMode = 'grid' | 'free' | 'stack' | 'list' | 'equal' | 'masonry';

const FOLDER_LIST_ROW_HEIGHT = 26;
const FOLDER_LIST_GAP = 6;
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
const EMPTY_FOCUS_ITEMS:readonly CanvasItem[]=[];
const noopAppearanceSubscribe=()=>()=>{};
const emptyAppearanceRevision=()=>0;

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
  const wheelRoot=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>wheelRoot.current?bindFolderWheel(wheelRoot.current):undefined,[]);
  const { listFolderChildren } = actions;
  const workbench=actions.folderWorkbench;
  const workbenchPane=workbench?.getPane(item.id);
  const allowBlankNodeDrag=Boolean(selected&&!workbenchPane&&!isItemLocked(item));
  const allowBlankLayoutDrag=Boolean(selected&&workbenchPane&&!isItemLocked(item));
  useLayoutEffect(()=>allowBlankNodeDrag&&wheelRoot.current?bindFolderBlankDragGuard(wheelRoot.current):undefined,[allowBlankNodeDrag]);
  useSyncExternalStore(workbenchPane&&workbench?workbench.subscribeAppearance:noopAppearanceSubscribe,
    workbenchPane&&workbench?workbench.getAppearanceRevision:emptyAppearanceRevision,
    emptyAppearanceRevision);
  const appearance=workbenchPane?.appearance;
  const pathStatus=workbenchPane?.pathStatus;
  const [retrying,setRetrying]=useState(false);
  const intelView = useSyncExternalStore(
    actions.subscribeIntelligence,
    () => actions.getFolderIntelligenceView(item.sourcePath ?? null),
  );
  const intelRootPath = actions.getIntelligenceRootPath();
  const viewMode: FolderViewMode = isFolderViewMode(item.metadata.viewMode)
    ? item.metadata.viewMode
    : 'grid';
  const gridSession=`${actions.getGridProject?.()??0}:${item.id}`;
  const persistedGridSize=readFolderGridSize(item.metadata);
  const [gridSizeDraft,setGridSizeDraft]=useState<{session:string;size:number}|null>(null);
  const gridSize=gridSizeDraft?.session===gridSession?gridSizeDraft.size:persistedGridSize;
  const gridMetrics=folderGridMetrics(gridSize,item.size.width);
  const previewGridSize=(size:number|null)=>setGridSizeDraft(size===null?null:{session:gridSession,size});
  const saveGridSize=(size:number)=>{
    setGridSizeDraft(null);
    if(gridSession!==`${actions.getGridProject?.()??0}:${item.id}`||isItemLocked(item)||size===persistedGridSize)return;
    actions.updateItemMetadata(item.id,{[FOLDER_GRID_SIZE_KEY]:size});
  };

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

  const activeBrowsePath = isLazyDirectory&&!pathStatus ? (workbenchPane?.path ?? item.sourcePath ?? '') : '';
  const requestKey = activeBrowsePath ? `${activeBrowsePath}::${scanRevision}` : '';
  const [lazyState, setLazyState] = useState<{
    requestKey: string;
    entries: IndexedEntrySummary[];
    totalCount: number;
    recursiveCount: number;
    readError?:boolean;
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
    void listFolderChildren(activeBrowsePath, 0, LAZY_PAGE_SIZE)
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
            readError: true,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [listFolderChildren, activeBrowsePath, requestKey]);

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
    void listFolderChildren(activeBrowsePath, lazyEntries.length, LAZY_PAGE_SIZE)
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
    listFolderChildren,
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

  const pane = useMemo(() => actions.folderPane?.prepare(item.metadata), [actions.folderPane, item.metadata]);
  const paneOpen = pane?.open === true;

  const hasAnyImages = useMemo(
    () =>
      lazyEntries.some((entry) => entry.kind === 'image') ||
      fullMaterializedChildren.some((child) => child.kind === 'image' && Boolean(child.sourcePath)) ||
      pane?.hasImages === true,
    [fullMaterializedChildren, lazyEntries, pane],
  );

  // Subscribe to lazy thumbnail updates for both lazy and materialized image previews.
  const lazyThumbMap = useSyncExternalStore(
    (listener) => (hasAnyImages ? actions.subscribeLazyThumbs(listener) : () => {}),
    () => (hasAnyImages ? actions.getLazyThumbMap() : EMPTY_THUMB_MAP),
    () => EMPTY_THUMB_MAP,
  );

  const previewList = useMemo<CanvasItem[]>(() => {
    const basePreviews = fullMaterializedChildren.map((child) => {
      if (child.kind === 'image' && (!child.displayUrl || child.loadedLod !== 'lod1')) {
        const cachedUrl = lazyThumbMap.get(child.id);
        return { ...child, displayUrl: cachedUrl ?? null, loadedLod: 'lod1' as const };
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
    const seen = new Set(lazyItems.map(previewKey));
    const merged = [...lazyItems];
    for (const extra of basePreviews) {
      const key = previewKey(extra);
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(extra);
      }
    }
    return merged;
  }, [fullMaterializedChildren, isLazyDirectory, item.id, lazyEntries, lazyThumbMap]);

  const resolvePreview = useCallback((entry: IndexedEntrySummary) =>
    isLazyDirectory && entry.path
      ? indexedEntryToPreviewItem(entry, item.id, lazyThumbMap.get(entry.id) ?? null)
      : undefined,
    [isLazyDirectory, item.id, lazyThumbMap],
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

  // Only source/count/policy changes may resize a folder. Showing or disabling a pane
  // is a presentation change, including for old documents saved with an auto-sized split.
  const lastSizing = useRef<{ id: string; count: number; ready: boolean; policy: string; managed:boolean } | null>(null);
  useEffect(() => {
    const old = lastSizing.current;
    const managed = Boolean(workbenchPane);
    lastSizing.current = { id: item.id, count: totalCount, ready: countsReady, policy: sizePolicy, managed };
    if (old?.id === item.id && old.count === totalCount && old.ready === countsReady && old.policy === sizePolicy && old.managed === managed) return;
    if (!countsReady || sizePolicy !== 'auto' || paneOpen || workbenchPane) {
      return;
    }
    actions.applyFolderAutoSize(item.id, totalCount);
  }, [actions, countsReady, item.id, sizePolicy, totalCount, paneOpen, workbenchPane]);

  const mainItems = useMemo(() => pane?.filterMain(previewList) ?? previewList, [pane, previewList]);
  const mainCount = totalCount - (previewList.length - mainItems.length);
  // Keep subfolders and files unified, applying S2 folding when active.
  const { heroChild, displayItems: unsortedItems } = useMemo(() => {
    const visible = intelView?.hiddenRelPaths.size ? mainItems.filter((child) => {
      const rel = toRelPath(intelRootPath, child.sourcePath);
      return isFolderItem(child) || !rel || !intelView.hiddenRelPaths.has(rel);
    }) : mainItems;
    const hero =
      item.metadata.proportional === true
        ? visible.find((c) => !isFolderItem(c) && c.metadata.hero === true) ??
          visible.find((c) => c.kind === 'image') ??
          null
        : visible.find((c) => !isFolderItem(c) && c.metadata.hero === true) ?? null;
    return { heroChild: hero, displayItems: hero ? visible.filter((c) => c.id !== hero.id) : visible };
  }, [intelRootPath, intelView, item.metadata.proportional, mainItems]);

  const displayItems=useMemo(()=>workbenchPane
    ?applyGridOrder(unsortedItems,fileKey,readGridOrder(item.metadata.gridItemOrder))
    :unsortedItems,[workbenchPane,unsortedItems,item.metadata.gridItemOrder]);
  const browseItems=useMemo(()=>heroChild?[heroChild,...displayItems]:displayItems,[heroChild,displayItems]);
  const referenceMarker=folderReferenceMarker(item,actions.getCanvasRootPath?.());
  const externalReference=referenceMarker==='external';
  const folderUnavailable=(!!workbenchPane||externalReference)&&(!!pathStatus||(lazyMatched&&!!lazyState.readError));
  const focusItems=useMemo(()=>pane?.getPaneItems?.(previewList,resolvePreview)??EMPTY_FOCUS_ITEMS,[pane,previewList,resolvePreview]);
  const orderedFocusItems=useMemo(()=>workbenchPane?applyGridOrder(focusItems,fileKey,readGridOrder(item.metadata.gridItemOrder)):focusItems,
    [focusItems,workbenchPane,item.metadata.gridItemOrder]);
  const grid=useFolderGrid(item,browseItems,actions,!!workbenchPane&&!folderUnavailable,loadMore,isLazyDirectory&&lazyEntries.length<lazyTotalCount,orderedFocusItems);
  const isLensDimmed = Boolean(
    intelView?.activeMaterialLens && intelView.lensMatchedRelPaths.size === 0,
  );

  // Dynamic count of items NOT currently shown in the folder node's visible area.
  const heroVisibleCount = heroChild ? 1 : 0;
  const shownCount =
    viewMode === 'grid' || viewMode === 'list'
      ? Math.min(totalCount, heroVisibleCount + viewportStats.visibleCount)
      : viewMode === 'stack'
        ? Math.min(totalCount, heroVisibleCount + Math.min(9, displayItems.length))
        : Math.min(totalCount, heroVisibleCount + displayItems.length);
  const notVisibleCount = Math.max(0, mainCount - (mainItems.length - displayItems.length - heroVisibleCount) - shownCount);

  const expandedKeySet = new Set([...(expandedChildKeys??[]),...(workbenchPane?.childKeys??[])].map(value=>value.replaceAll('\\','/').toLowerCase()));

  const isChildExpanded = (child: CanvasItem): boolean =>
    isFolderItem(child) &&
    (expandedKeySet.has(child.id.toLowerCase()) ||
      (Boolean(child.sourcePath) && expandedKeySet.has(previewKey(child))));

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
    if(physicalFile(child)&&event.currentTarget.closest('[data-wb-relations-active="true"]'))return;
    if (isFolderItem(child)) {
      actions.openSubFolderNode(item.id, child);
    } else {
      actions.openLightbox(child);
    }
  };



  const previewUrls = useMemo(() => {
    const urls = new Map<string,string>();
    for (const child of previewList) {
      const rel = toRelPath(intelRootPath,child.sourcePath);
      if (rel && child.displayUrl) urls.set(rel, child.displayUrl);
    }
    return urls;
  }, [previewList,intelRootPath]);
  const filePresentation = (child: CanvasItem) => {
    const rel = !isFolderItem(child) && toRelPath(intelRootPath, child.sourcePath);
    if (!rel || !intelView) return {};
    const atlas = intelView.atlasByCover.get(rel);
    const versions = intelView.foldHiddenByPrimary.get(rel) ?? [];
    const group = intelView.groups?.get(rel);
    const members = group?.members ?? (atlas ? [...new Set([...atlas.memberRelPaths, ...versions])] : versions);
    const matching = (path: string) => intelView.activeMaterialLens
      ? intelView.lensMatchedRelPaths.has(path) : intelView.inspectedRelPath === path;
    const highlighted = matching(rel) || members.some((p) => intelView.hiddenRelPaths.has(p) && matching(p));
    const status = intelView.fileStatusByRelPath.get(rel);
    const stage = status?.stage ?? intelView.stage;
    const count = members.filter((m) => m !== rel).length;
    const stacked = members.some((m) => intelView.hiddenRelPaths.has(m));
    const progress = <FileProgress status={status} stage={stage} />;
    const groupName = group?.label ?? (atlas ? '图集' : '版本');
    const button = count > 0 && (
      <button type="button" className="fl-rf-folder-tile-fold-btn nodrag nopan"
        aria-label={`${child.title} · 查看${groupName}（${count + 1}）`}
        title={`查看${count + 1} 个文件，可单独显示或拖到画布`}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          actions.openVersionPeek(rel, members, atlas ? atlas.prefix + ' 图集' : child.title, rect.right, rect.top, item.id);
        }}>
        {groupName + ' ' + (count + 1) + (stacked ? '' : ' · 已展开')} ▾
      </button>
    );
    const covers = stacked ? [rel, ...members.filter(path => intelView.hiddenRelPaths.has(path)).slice(0,4)] : [];
    return { button, progress, stacked, highlighted, covers };
  };

  const renderTile = (
    child: CanvasItem,
    extraClass = '',
    itemAction?: ReactNode,
  ) => {
    const isSubFolder = isFolderItem(child);
    const expanded = isChildExpanded(child);
    const badge = getFormatBadge(child);
    const { button, progress, stacked: isStacked, highlighted, covers } = filePresentation(child);
    const tileClass = [
      'fl-rf-folder-tile nodrag nopan',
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
        key={child.id}
        className={tileClass}
        data-child-kind={child.kind}
        data-expanded={expanded ? 'true' : undefined}
        data-linked={highlighted || undefined}
        data-stacked={isStacked ? 'true' : undefined}
        title={title}
        {...grid.attrs(child)}
        onContextMenu={event=>grid.contextMenu(child,event)}
        role={workbenchPane?'option':undefined}
        aria-selected={workbenchPane?grid.selectedSet.has(fileKey(child)):undefined}
        tabIndex={workbenchPane?0:undefined}
        onKeyDown={event=>grid.keydown(child,event,viewMode==='grid'?viewportStats.columns:1)}
        onPointerDown={(event) => grid.start(child,event)}
        onClick={(event) => {
          if(workbenchPane){grid.click(child,event);return;}
          event.stopPropagation();
          if (!isSubFolder && child.sourcePath) actions.inspectFileInLineage(child.sourcePath, false);
        }}
        onDoubleClick={(event) => handleChildDoubleClick(child, event)}
      >
        <div className="fl-rf-folder-tile-thumb-wrap">
          <div className="fl-rf-folder-tile-thumb">
          {isStacked && covers ? (
            <FileCoverFlow canvasWheelBoundary variant="mini" items={covers}
              cover={path => ({id:path, name:path.split('/').pop() ?? path, url:previewUrls.get(path)})}/>
          ) : child.kind === 'image' && child.displayUrl ? (
            <img
              src={child.displayUrl}
              alt={child.title}
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ) : (
            <span className="fl-rf-folder-fallback">
              <FileThumbFallback isDir={isSubFolder} name={child.title} />
            </span>
          )}
          {progress}
          {button}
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
          {itemAction}
          </div>
        </div>
        <span className="fl-rf-folder-tile-name">{child.title}</span>
      </div>
    );
  };

  const renderListRow = (child: CanvasItem, itemAction?: ReactNode) => {
    const isSubFolder = isFolderItem(child);
    const expanded = isChildExpanded(child);
    const badge = getFormatBadge(child);
    const { button, progress, highlighted } = filePresentation(child);
    return (
      <div
        key={child.id}
        data-linked={highlighted || undefined}
        className={expanded ? 'fl-rf-folder-list-row nodrag nopan is-expanded' : 'fl-rf-folder-list-row nodrag nopan'}
        data-child-kind={child.kind}
        data-expanded={expanded ? 'true' : undefined}
        title={
          isSubFolder
            ? expanded
              ? `${child.title}（已在右侧展开，双击定位）`
              : `${child.title}（双击在右侧展开子文件夹节点）`
            : `${child.title}（拖出创建引用，双击预览）`
        }
        {...grid.attrs(child)}
        onContextMenu={event=>grid.contextMenu(child,event)}
        role={workbenchPane?'option':undefined}
        aria-selected={workbenchPane?grid.selectedSet.has(fileKey(child)):undefined}
        tabIndex={workbenchPane?0:undefined}
        onKeyDown={event=>grid.keydown(child,event,viewMode==='grid'?viewportStats.columns:1)}
        onPointerDown={(event) => grid.start(child,event)}
        onClick={(event) => {
          if(workbenchPane){grid.click(child,event);return;}
          event.stopPropagation();
          if (!isSubFolder && child.sourcePath) actions.inspectFileInLineage(child.sourcePath, false);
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
            <span className="fl-rf-folder-fallback">
              <FileThumbFallback isDir={isSubFolder} name={child.title} size={18} />
            </span>
          )}
        </span>
        <span className="fl-rf-folder-list-name">{child.title}</span>
        {progress}
        {button}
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
        {itemAction}
      </div>
    );
  };

  const renderCollectionView = (
    items: readonly CanvasItem[],
    countForStack: number,
    options?: {
      renderAction?: (item: CanvasItem) => ReactNode;
      onViewportStats?: (stats: VirtualViewportStats) => void;
      onEnd?: () => void;
      scroll?: {initialScrollTop:number;onScrollTopChange:(top:number)=>void};
    },
  ) => {
    const renderAction = options?.renderAction;

    if (items.length === 0) {
      return null;
    }

    if (viewMode === 'list') {
      return (
        <VirtualScrollGrid
          items={items}
          columns={1}
          rowHeight={FOLDER_LIST_ROW_HEIGHT}
          revealIndex={grid.reveal?items.findIndex(f=>fileKey(f)===grid.reveal):undefined}
          gap={FOLDER_LIST_GAP}
          overscanRows={4}
          className="fl-rf-folder-list fl-rf-folder-list--virtual"
          getKey={(child) => child.id}
          onVisibleItemsChange={handleVisibleItemsChange}
          onViewportStatsChange={options?.onViewportStats}
          onEndReached={options?.onEnd}
          initialScrollTop={options?.scroll?.initialScrollTop??(options?.onViewportStats?workbenchPane?.scrollTop:undefined)}
          onScrollTopChange={options?.scroll?.onScrollTopChange??(options?.onViewportStats&&workbenchPane?(top)=>actions.folderWorkbench?.recordScroll(item.id,top):undefined)}
          renderItem={(child) => renderListRow(child, renderAction?.(child))}
        />
      );
    }

    if (viewMode === 'stack') {
      return (
        <div className="fl-rf-folder-stack">
          <FileCoverFlow
            canvasWheelBoundary variant="compact"
            cardClass="fl-rf-folder-stack-card nodrag nopan"
            items={items}
            cover={child => ({
              id: child.id, name: child.title, url: child.displayUrl,
              format: isFolderItem(child) ? '目录' : getFormatBadge(child)?.label,
            })}
            onVisible={handleVisibleItemsChange}
            onEnd={options?.onEnd}
            cardData={workbenchPane?grid.attrs:undefined}
            revealId={grid.reveal?items.find(f=>fileKey(f)===grid.reveal)?.id:undefined}
            onChoose={(child,event) => {
              if(workbenchPane){if(!event?.currentTarget.closest('[data-wb-relations-active="true"]'))grid.choose(child,event);return;}
              if (child.sourcePath && !isFolderItem(child)) actions.inspectFileInLineage(child.sourcePath,false);
            }}
            onContextMenu={grid.contextMenu}
            onOpen={handleChildDoubleClick}
            onDragFile={(child, event) => grid.start(child,event)}
            renderOverlay={child => {
              const { button, progress, highlighted } = filePresentation(child);
              return <>
                {highlighted && <span className="fl-cover-linked" data-linked="true" />}
                {progress}{button}
                {renderAction?.(child)}
              </>;
            }}
          />
          <button type="button" className="fl-rf-folder-stack-hint" onClick={handleSideExpand}>
            在右侧浏览 ({countForStack})
          </button>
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
              renderAction?.(child),
            ),
          )}
        </div>
      );
    }

    if (viewMode === 'equal') {
      return (
        <div className="fl-rf-folder-equal">
          {items.map((child) =>
            renderTile(child, 'fl-rf-folder-tile--equal', renderAction?.(child)),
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
              renderAction?.(child),
            ),
          )}
        </div>
      );
    }

    return (
      <VirtualScrollGrid
        items={items}
        columns={3}
        fixedItemWidth={gridMetrics.size}
        revealIndex={grid.reveal?items.findIndex(f=>fileKey(f)===grid.reveal):undefined}
        rowHeight={gridMetrics.rowHeight}
        gap={gridMetrics.gap}
        overscanRows={2}
        className="fl-rf-folder-grid fl-rf-folder-grid--virtual"
        getKey={(child) => child.id}
        onVisibleItemsChange={handleVisibleItemsChange}
        onViewportStatsChange={options?.onViewportStats}
        onEndReached={options?.onEnd}
        initialScrollTop={options?.scroll?.initialScrollTop??(options?.onViewportStats?workbenchPane?.scrollTop:undefined)}
        onScrollTopChange={options?.scroll?.onScrollTopChange??(options?.onViewportStats&&workbenchPane?(top)=>actions.folderWorkbench?.recordScroll(item.id,top):undefined)}
        renderItem={(child) => renderTile(child, '', renderAction?.(child))}
      />
    );
  };

  const topPane=Boolean(!folderUnavailable&&pane?.placement==='top');
  const folderChrome=<>
          <div className="fl-rf-folder-header">
            <span className="fl-rf-folder-icon">
              <FolderIcon size={15} />
            </span>
            <span className={'fl-rf-folder-title'+(workbenchPane?' fl-workbench-handle nodrag nopan':'')} title={workbenchPane ? item.title+' · 拖动标题移动分区（不移动文件）' : item.sourcePath || item.title}
              tabIndex={workbenchPane?0:undefined}
              onKeyDown={workbenchPane?event=>{if(event.key==='Escape'){event.stopPropagation();actions.folderWorkbench?.cancelDrag();}}:undefined}
              onPointerDown={workbenchPane?event=>actions.startWorkbenchDrag?.(item,event):undefined}>
              {item.title}
            </span>
            {referenceMarker?<FolderReferenceMarker kind={referenceMarker} path={item.sourcePath} confirmedPath={workbenchPane?.path} compact={item.size.width<220}/>:null}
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
                  : intelView.stage === 'production' || intelView.stage === 'order' ? intelView.stageLabel + '文件' : intelView.stageLabel}
              </button>
            ) : null}
            {intelView && intelView.crossDirPairCount > 0 ? (
              <button
                type="button"
                className="fl-rf-folder-pairs-pill nodrag nopan"
                title={`与其它目录存在 ${intelView.crossDirPairCount} 对文件关联（点击打开关联面板）`}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  actions.openLineagePanel(intelView.folderRelPath);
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
              {item.kind==='folder' && item.sourcePath && actions.folderWorkbench ? (
                <button type="button" className="fl-rf-folder-mode-btn fl-workbench-handle nodrag nopan"
                  data-workbench-handle={item.id} aria-label={workbenchPane?'移动分区 '+item.title:'加入主容器 '+item.title}
                  title={workbenchPane?'拖动移动或交换分区':'点击加入主容器，或拖放选择分区位置'}
                  onPointerDown={event=>actions.startWorkbenchDrag?.(item,event)}
                  onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();actions.folderWorkbench?.cancelDrag();}}}
                  onClick={event=>{event.stopPropagation();if(event.detail===0&&!workbenchPane)actions.folderWorkbench?.add(item);}}
                >{workbenchPane?<svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="currentColor">{[5,10,15].map(y=><g key={y}><circle cx="7" cy={y} r="1.45"/><circle cx="13" cy={y} r="1.45"/></g>)}</svg>:'入容器'}</button>
              ):null}
              {workbenchPane ? <WorkbenchPaneMenu id={item.id} title={item.title}
                nested={Boolean(workbenchPane.parentId)} focused={isFocused}
                onFocus={handleToggleFocus} onRemove={()=>actions.folderWorkbench?.remove(item.id)}
                roleAction={intelView && intelView.stage !== 'other' && item.sourcePath ? {
                  label: '角色：'+intelView.stageLabel+' · '+intelView.policyLabel,
                  run: ()=>actions.openFolderRuleModal(item.sourcePath!, item.title),
                } : undefined}
                relationAction={intelView && intelView.crossDirPairCount > 0 ? {
                  label: '查看文件关联（'+intelView.crossDirPairCount+' 对）',
                  run: ()=>actions.openLineagePanel(intelView.folderRelPath),
                } : undefined}
              /> : <>
                <button
                type="button"
                className="fl-rf-folder-mode-btn"
                title="折叠为胶囊，保留后续节点和连线"
                aria-label={`折叠为胶囊 ${item.title}`}
                disabled={isItemLocked(item)}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  stopNodeEvent(event);
                  actions.toggleFolderCapsule(item.id);
                }}
              >
                −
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
              </>}
            </div>
          </div>

          {workbenchPane||viewMode==='grid'?<div className="fl-folder-display-meta">
            {workbenchPane?<div className="fl-workbench-source" title={workbenchPane.path}>
              {appearance?<span className="fl-workbench-depth" aria-label={appearance.depthLabel}>{appearance.depthLabel}</span>:null}
              <span className="fl-workbench-path">{workbenchPane.path}</span>
            </div>:null}
            {viewMode==='grid'?<FolderGridSizeSlider key={gridSession} id={item.id} title={item.title}
              persisted={persistedGridSize} value={gridSize} effective={gridMetrics.size}
              disabled={isItemLocked(item)||folderUnavailable}
              onPreview={previewGridSize} onCommit={saveGridSize}/>:null}
          </div>:null}
  </>;
  const renderedPane=!folderUnavailable&&pane?.render({
          item, actions, previews: previewList, resolvePreview, documentEpoch:actions.getGridProject?.(),
          allowBlankNodeDrag,
          renderKindIcon: (kind, size) => <NodeKindIcon kind={kind} size={size} />,
          renderCollection: (items, renderAction,scroll) =>
            renderCollectionView(workbenchPane?applyGridOrder(items,fileKey,readGridOrder(item.metadata.gridItemOrder)):items,items.length,{renderAction,scroll}),
        });

  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      showFormatBadge={false}
      resizer={
        <NodeResizer
          nodeId={item.id}
          isVisible={Boolean(selected) && !isItemLocked(item) && !workbenchPane}
          minWidth={pane?.minWidth ?? 160}
          minHeight={pane?.minHeight??100}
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
      }
      toolbarActions={
          <>
            <select aria-label="显示方式" title="文件夹显示方式" value={viewMode}
              className="fl-rf-toolbar-btn nodrag nopan" disabled={isItemLocked(item)}
              onMouseDown={event=>event.stopPropagation()}
              onChange={event=>actions.updateItemMetadata(item.id,{viewMode:event.target.value})}>
              <option value="grid">网格</option>
              <option value="list">列表</option>
              <option value="stack">封面浏览</option>
              <option value="equal">等宽</option>
              <option value="masonry">瀑布流</option>
              <option value="free">自由排列</option>
            </select>
            {!workbenchPane?<button
              type="button"
              className="fl-rf-toolbar-btn"
              title={`按直接条目数 (${totalCount} 项) 恢复自动分档尺寸 (${activeTier.width}×${activeTier.height})`}
              aria-label={`适应内容大小 ${item.title}`}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleFitToContent}
            >
              适应内容大小
            </button>:null}
            {isExpandedSubfolder && !workbenchPane ? (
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
        <div ref={wheelRoot} className="fl-rf-folder-split"
          data-folder-blank-drag={allowBlankNodeDrag?'native':allowBlankLayoutDrag?'layout':undefined}
          tabIndex={allowBlankLayoutDrag?-1:undefined}
          onPointerDown={event=>{
            if(!allowBlankLayoutDrag||event.button!==0||event.pointerType==='touch'||
              event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||
              event.currentTarget.closest('[data-wb-relations-active="true"]')||
              !isBlankFolderDragHit(event.currentTarget,event.target,event))return;
            actions.startWorkbenchDrag?.(item,event);
          }}
          onContextMenu={event=>{
            if(!folderUnavailable&&activeBrowsePath&&
              (event.target as Element).closest('.fl-rf-folder-content,.fl-rf-folder-empty')){
              actions.openFolderMenu?.(item.id,activeBrowsePath,[],event);
            }
          }}
          onClick={event=>{
            if(grid.selectedSet.size>0&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&
              isBlankFolderDragHit(event.currentTarget,event.target,event))grid.clear();
          }} data-folder-pane-placement={!folderUnavailable?pane?.placement:undefined} data-workbench-pane={workbenchPane?item.id:undefined}
          data-folder-reference={referenceMarker??undefined}
          data-workbench-family={appearance?.family} data-workbench-depth={appearance?.depth}
          data-workbench-root={appearance?.rootId}
          style={{...(appearance?{'--fl-wb-accent':appearance.accent,'--fl-wb-header':appearance.header,
            '--fl-wb-border':appearance.border}:{}),'--fl-folder-preview-size':`${gridMetrics.size}px`,
            '--fl-folder-preview-row-height':`${gridMetrics.rowHeight}px`} as CSSProperties}>
        {topPane?<><div className="fl-rf-folder-chrome">{folderChrome}</div>{renderedPane}</>:null}
        <div data-folder-pane-main={pane&&!folderUnavailable?item.id:undefined} data-grid-drop-folder={workbenchPane&&!folderUnavailable?item.id:undefined} data-stage={intelView?.stage} className={isLensDimmed ? 'fl-rf-folder-body is-lens-dimmed' : 'fl-rf-folder-body'}>
          {!topPane&&folderChrome}
          {workbenchPane && !folderUnavailable && grid.selectedSet.size>0 ? <div className="fl-grid-selection nodrag nopan" aria-label="文件选择操作">
            <span aria-live="polite">已选 {grid.selectedSet.size} 项</span>
            {grid.nativeFile&&actions.accessOriginalFile?<><button aria-label="打开原文件" title="使用系统默认应用打开" type="button"
              onClick={e=>{e.stopPropagation();if(grid.nativeFile)actions.accessOriginalFile?.(item.id,grid.nativeFile,'open');}}>打开</button>
              <button aria-label="在资源管理器中显示" title="在资源管理器中显示位置" type="button"
              onClick={e=>{e.stopPropagation();if(grid.nativeFile)actions.accessOriginalFile?.(item.id,grid.nativeFile,'reveal');}}>位置</button></>:null}
            {grid.nativeFile&&physicalFile(grid.nativeFile)&&actions.exportOriginalFile?<button type="button" draggable
              title="按住拖到其他程序，只导出这个原文件的副本" aria-label="拖出原文件"
              onPointerDown={e=>e.stopPropagation()}
              onDragStart={e=>{e.preventDefault();e.stopPropagation();if(grid.nativeFile)actions.exportOriginalFile?.(item.id,grid.nativeFile);}}>拖出原文件</button>:null}
            <button type="button" aria-label="清除文件选择" onClick={e=>{e.stopPropagation();grid.clear();}}>清除</button>
          </div>:null}
          {folderUnavailable ? <div className="fl-rf-folder-empty" role="status" data-workbench-path-status={pathStatus??'unavailable'}>
            <span>{pathStatus==='unverified'?'目录路径待确认，已保留原引用':'目录暂不可用，已保留引用'}</span>
            <small title={workbenchPane?.path??item.sourcePath??undefined}>{workbenchPane?.path??item.sourcePath}</small>
            <button type="button" className="fl-btn nodrag nopan" disabled={retrying}
              onClick={()=>{if(workbenchPane&&workbench){setRetrying(true);void workbench.retryPath(item.id).finally(()=>setRetrying(false));}
                else actions.updateItemMetadata(item.id,{scanRevision:scanRevision+1});}}>
              {retrying?'正在检查…':'重新检查路径'}</button>
          </div> : mainCount === 0 || previewList.length === 0 ? (
            <div className="fl-rf-folder-empty">
              {lazyLoading ? (
                <span>正在读取当前目录…</span>
              ) : previewList.length > 0 ? (
                <span>{pane?.emptyMessage ?? '暂无文件'}</span>
              ) : item.sourcePath ? (
                <span className="truncate" title={item.sourcePath}>
                  {item.sourcePath}
                </span>
              ) : (
                <span>暂无文件</span>
              )}
            </div>
          ) : (
            <div role={workbenchPane?'listbox':undefined} aria-label={workbenchPane?item.title+' 文件网格':undefined}
              aria-multiselectable={workbenchPane?true:undefined} className={'fl-rf-folder-content nopan'+(allowBlankNodeDrag?'':' nodrag')}>
              {/* Proportional Hero Asset */}
              {heroChild ? (
                <div className="fl-rf-folder-hero">
                  {renderTile(heroChild, 'fl-rf-folder-tile--hero')}
                </div>
              ) : null}

              {/* Unified Virtualized Cards Area (files + subfolders rendered identically) */}
              {renderCollectionView(displayItems, mainCount, {
                onViewportStats: handleViewportStatsChange,
                onEnd: isLazyDirectory && lazyEntries.length<lazyTotalCount ? loadMore : undefined,
              })}
            </div>
          )}

          {notVisibleCount > 0 ? (
            <button
              type="button"
              className="fl-rf-folder-more fl-rf-folder-more-btn nodrag nopan"
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleSideExpand}
              title="在文件夹内滚动可查看全部内容，或在右侧浏览"
            >
              {loadingMore
                ? '正在加载更多…'
                : `当前视野外还有 ${notVisibleCount} 项 · 滚动或在右侧浏览`}
            </button>
          ) : (viewMode === 'grid' || viewMode === 'list') &&
            (activeTier.scrolls || viewportStats.atEnd) &&
            mainCount > 20 ? (
            <div className="fl-rf-folder-more is-at-end">
              已到底 · 共 {mainCount} 项
            </div>
          ) : null}
        </div>

        {!topPane&&renderedPane}
        </div>
      </BaseCanvasNode>
  );
});
