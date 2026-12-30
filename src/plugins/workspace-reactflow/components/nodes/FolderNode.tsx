import { pathInWatch, watchRescanTouches } from '@core/services/directoryWatch';
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, FolderIcon, GripVerticalIcon, MinusIcon, SettingsIcon, PanelRightIcon, FolderInputIcon, XIcon, EyeIcon, MinimizeIcon, ChevronUpIcon, ExternalLinkIcon, FolderOpenIcon, RotateCwIcon, GridIcon, LayersIcon, LinkIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { FolderBrowserToolbarAction } from './FolderBrowserToolbarAction';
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
import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';
import {
  getDirectoryTier,
  readDirectorySizePolicy,
} from '../../logic/directorySize';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { VirtualScrollGrid, type VirtualViewportStats } from '@shared/VirtualScrollGrid';
import { BaseCanvasNode, NodeKindIcon } from './BaseCanvasNode';
import { formatFileSize, FolderThumb, FolderThumbCollage } from '@core/file-browser';
import { FileThumbFallback } from '@core/file-browser/components/FileThumbFallback';
import { listFolderGroups, type FolderListingEntry } from '@core/browser-workspace/logic/folderListing';
import { FileCoverFlow } from '@shared/FileCoverFlow';
import { FileProgress } from './FileProgress';
import { FolderReferenceMarker } from './FolderReferenceMarker';
import { folderReferenceMarker } from '../../logic/folderReferenceMarker';
import { useFolderGrid } from '../useFolderGrid';
import { bindFolderWheel } from '../folderWheelRouting';
import { folderMarqueeViewport, isBlankFolderDragHit } from '../folderBlankDrag';
import { bindMarqueeSelection } from '@shared/marqueeSelection';
import { applyGridOrder, fileKey, physicalFile, readGridOrder } from '../../logic/folderGrid';
import { WorkbenchPaneMenu } from './WorkbenchPaneMenu';
import { FolderGridSizeSlider } from './FolderGridSizeSlider';
import { FolderOrganizeControls } from './FolderOrganizeControls';
import { trackFolderDisplayDisclosure, closeFolderDisplayDisclosure } from '../folderDisplayDisclosure';
import { VersionFrameGrid } from './VersionFrameGrid';
import { FOLDER_VERSION_DISPLAY_KEY, readFolderVersionDisplay, versionBlocks, versionMembership } from '../../logic/folderVersionDisplay';
import { FOLDER_GRID_SIZE_KEY, readFolderGridSize, folderGridMetrics } from '../../logic/folderGridSize';
import {
  FOLDER_GROUP_BY_KEY,
  FOLDER_GROUP_LABELS,
  FOLDER_SORT_LABELS,
  FOLDER_SORT_BY_KEY,
  FOLDER_SORT_DIR_KEY,
  groupFolderItems,
  hasExplicitFolderSort,
  readFolderGroupBy,
  readFolderSortBy,
  readFolderSortDir,
  sortFolderItems,
  type FolderGroupBy,
  type FolderItemGroup,
  type FolderSortDir,
  type FolderSortField,
} from '../../logic/folderOrganization';
import {
  applyIncrementalFolderChanges,
  mergePreservingEntries,
} from '../../logic/folderIncremental';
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
const ORGANIZED_PAGE_SIZE = 500;
const GROUP_RENDER_STEP = 180;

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

const CanvasSubFolderThumb = memo(function CanvasSubFolderThumb({
  folder,
  listChildren,
  compact = false,
  size,
}: {
  folder: CanvasItem;
  listChildren: (
    parentPath: string,
    offset: number,
    limit: number,
  ) => Promise<{ entries: IndexedEntrySummary[]; totalCount: number }>;
  compact?: boolean;
  size?: number;
}) {
  const actions = useWorkspaceActions();
  const [discovered, setDiscovered] = useState<readonly IndexedEntrySummary[]>([]);
  const maxImages = compact ? 1 : 4;

  const handleDiscovered = useCallback(
    (entries: readonly IndexedEntrySummary[]) => {
      setDiscovered(entries);
      if (entries.length > 0) {
        actions.requestFolderThumbnails(entries, folder.title);
      }
    },
    [actions, folder.title],
  );

  const subscribe = useCallback(
    (listener: () => void) =>
      discovered.length > 0 ? actions.subscribeLazyThumbs(listener) : () => {},
    [actions, discovered.length],
  );

  const urlSnapshot = useSyncExternalStore(
    subscribe,
    () => {
      if (discovered.length === 0) return '';
      const urls: string[] = [];
      for (const entry of discovered) {
        const url = actions.getLazyThumbUrl(entry.id, entry.path);
        if (url) urls.push(url);
      }
      return urls.join('\n');
    },
    () => '',
  );

  const externalUrls = useMemo(
    () => (urlSnapshot ? urlSnapshot.split('\n') : []),
    [urlSnapshot],
  );

  const virtualUrls = useMemo(() => {
    if (folder.sourcePath) return [];
    const direct = actions.getChildItems(folder.id);
    const urls: string[] = [];
    for (const child of direct) {
      if (child.kind !== 'image') continue;
      const url = child.displayUrl ?? actions.getLazyThumbUrl(child.id, child.sourcePath);
      if (url) urls.push(url);
      if (urls.length >= maxImages) break;
    }
    return urls;
  }, [actions, folder.id, folder.sourcePath, maxImages]);

  if (!folder.sourcePath) {
    return <FolderThumbCollage urls={virtualUrls} compact={compact} size={size} />;
  }

  return (
    <FolderThumb
      folderPath={folder.sourcePath}
      compact={compact}
      size={size}
      maxImages={maxImages}
      listChildren={listChildren}
      externalThumbMode
      externalUrls={externalUrls}
      onEntriesDiscovered={handleDiscovered}
    />
  );
});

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
  const listSilentChildren = useCallback(
    (parentPath: string, offset: number, limit: number) =>
      listFolderChildren(parentPath, offset, limit, { silent: true }),
    [listFolderChildren],
  );
  const workbench=actions.folderWorkbench;
  const workbenchPane=workbench?.getPane(item.id);
  const displayDisclosure=useRef<HTMLDetailsElement>(null);
  const [displayOpen,setDisplayOpen]=useState(false);
  useEffect(()=>{
    if(!displayOpen)return;
    const disclosure=displayDisclosure.current;
    if(!disclosure)return;
    const close=(event:Event)=>{
      if(event.target instanceof Node&&!disclosure.contains(event.target))disclosure.open=false;
    };
    const untrack=trackFolderDisplayDisclosure(disclosure);
    window.addEventListener('pointerdown',close,true);
    return ()=>{
      untrack();
      window.removeEventListener('pointerdown',close,true);
    };
  },[displayOpen]);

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
  const groupBy: FolderGroupBy = readFolderGroupBy(item.metadata);
  const sortBy: FolderSortField = readFolderSortBy(item.metadata);
  const sortDir: FolderSortDir = readFolderSortDir(item.metadata);
  const isGrouped = groupBy !== 'none';
  const versionDisplay=readFolderVersionDisplay(item.metadata);
  const framedVersions=versionDisplay==='framed'&&viewMode==='grid'&&!isGrouped;
  const membership=useMemo(()=>versionMembership(intelRootPath,intelView),[intelRootPath,intelView]);
  const hiddenCount=framedVersions
    ? [...intelView?.hiddenRelPaths??[]].filter(path=>!membership.lookupRelative(path)).length
    : intelView?.hiddenCount??0;

  const folderGrouped = groupBy === 'folder';
  const explicitSort = hasExplicitFolderSort(item.metadata);
  const hasCustomSort = sortBy !== 'name' || sortDir !== 'asc';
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
  const handleGroupByChange=useCallback((next:FolderGroupBy)=>{
    if(isItemLocked(item)||next===groupBy)return;
    actions.updateItemMetadata(item.id,{[FOLDER_GROUP_BY_KEY]:next});
  },[actions,groupBy,item]);
  const handleSortByChange=useCallback((next:FolderSortField)=>{
    if(isItemLocked(item)||next===sortBy)return;
    const patch:Record<string,string|number|boolean|null|undefined>={[FOLDER_SORT_BY_KEY]:next};
    if(readGridOrder(item.metadata.gridItemOrder).length>0)patch.gridItemOrder='';
    actions.updateItemMetadata(item.id,patch);
  },[actions,item,sortBy]);
  const handleSortDirChange=useCallback((next:FolderSortDir)=>{
    if(isItemLocked(item)||next===sortDir)return;
    const patch:Record<string,string|number|boolean|null|undefined>={[FOLDER_SORT_DIR_KEY]:next};
    if(readGridOrder(item.metadata.gridItemOrder).length>0)patch.gridItemOrder='';
    actions.updateItemMetadata(item.id,patch);
  },[actions,item,sortDir]);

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
  const pathKey = activeBrowsePath ? `${activeBrowsePath}::${folderGrouped ? 'folder' : 'direct'}` : '';
  const [silentRefreshTick, setSilentRefreshTick] = useState(0);
  const requestKey = pathKey ? `${pathKey}::${scanRevision}::${silentRefreshTick}` : '';
  const preferLargePageRef = useRef(isGrouped || hasCustomSort);
  useLayoutEffect(() => {
    preferLargePageRef.current = isGrouped || hasCustomSort;
  }, [isGrouped, hasCustomSort]);
  const [lazyState, setLazyState] = useState<{
    pathKey: string;
    requestKey: string;
    entries: FolderListingEntry[];
    totalCount: number;
    recursiveCount: number;
    loadingFolders?: boolean;
    readError?:boolean;
  }>({
    pathKey: '',
    requestKey: '',
    entries: [],
    totalCount: 0,
    recursiveCount: 0,
  });
  const lazyStateRef = useRef(lazyState);
  useLayoutEffect(() => {
    lazyStateRef.current = lazyState;
  }, [lazyState]);
  const [loadingMore, setLoadingMore] = useState(false);

  // Lazily fetch the initial page; additional pages load seamlessly as the user scrolls.
  // Refreshing the same `pathKey` preserves currently rendered entries (no wipe/loading flash).
  useEffect(() => {
    if (!requestKey || !pathKey || !activeBrowsePath) {
      return;
    }
    let cancelled = false;
    const isSamePathRefresh = lazyStateRef.current.pathKey === pathKey && lazyStateRef.current.entries.length > 0;
    if (folderGrouped) {
      void listFolderGroups(
        activeBrowsePath,
        (parentPath, pageOffset) =>
          listFolderChildren(parentPath, pageOffset, ORGANIZED_PAGE_SIZE, { silent: isSamePathRefresh }),
        () => cancelled,
        (batch) => {
          if (cancelled || isSamePathRefresh) return;
          setLazyState((prev) => {
            const base = prev.requestKey === requestKey ? prev.entries : [];
            const seen = new Set(base.map((e) => e.id));
            const appended = batch.filter((e) => !seen.has(e.id));
            const nextEntries = appended.length > 0 ? [...base, ...appended] : base;
            return {
              pathKey,
              requestKey,
              entries: nextEntries,
              totalCount: nextEntries.length,
              recursiveCount: nextEntries.length,
              loadingFolders: true,
            };
          });
        },
      )
        .then((allEntries) => {
          if (cancelled) return;
          setLazyState((prev) => {
            const merged = prev.pathKey === pathKey
              ? mergePreservingEntries(prev.entries, allEntries)
              : allEntries;
            return {
              pathKey,
              requestKey,
              entries: merged,
              totalCount: merged.length,
              recursiveCount: merged.length,
              loadingFolders: false,
            };
          });
        })
        .catch(() => {
          if (!cancelled) {
            setLazyState({
              pathKey,
              requestKey,
              entries: [],
              totalCount: 0,
              recursiveCount: 0,
              loadingFolders: false,
              readError: true,
            });
          }
        });
      return () => {
        cancelled = true;
      };
    }
    const baseLimit = preferLargePageRef.current ? ORGANIZED_PAGE_SIZE : LAZY_PAGE_SIZE;
    const keep = isSamePathRefresh ? Math.max(baseLimit, lazyStateRef.current.entries.length) : baseLimit;
    const fetchVisiblePages = async () => {
      const page = await listFolderChildren(activeBrowsePath, 0, Math.min(ORGANIZED_PAGE_SIZE, keep), { silent: isSamePathRefresh });
      // Native directory pages cap at 500 entries. Reconcile only as far as
      // the last loaded row rather than truncating a scrolled folder to page 1.
      const entries = [...page.entries];
      while (!cancelled && entries.length && entries.length < keep && entries.length < page.totalCount) {
        const next = await listFolderChildren(activeBrowsePath, entries.length, Math.min(ORGANIZED_PAGE_SIZE, keep - entries.length), { silent: true });
        if (!next.entries.length) break;
        entries.push(...next.entries);
        page.totalCount = next.totalCount;
        page.totalRecursiveCount = next.totalRecursiveCount;
      }
      return { ...page, entries };
    };
    void fetchVisiblePages()
      .then((page) => {
        if (cancelled) {
          return;
        }
        setLazyState((prev) => {
          const merged = prev.pathKey === pathKey
            ? mergePreservingEntries(prev.entries, page.entries)
            : page.entries;
          return {
            pathKey,
            requestKey,
            entries: merged,
            totalCount: page.totalCount,
            recursiveCount: page.totalRecursiveCount,
            loadingFolders: false,
          };
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLazyState({
            pathKey,
            requestKey,
            entries: [],
            totalCount: 0,
            recursiveCount: 0,
            loadingFolders: false,
            readError: true,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [listFolderChildren, activeBrowsePath, pathKey, requestKey, folderGrouped]);

  // Apply live filesystem edits incrementally in place so saving/editing a file
  // updates only the affected entry & thumbnail without wiping or reloading the folder.
  useEffect(() => {
    if (!isLazyDirectory || !activeBrowsePath || !pathKey || !actions.subscribeFsChanges) {
      return;
    }
    return actions.subscribeFsChanges(({ rootPath, changes, rescanRequired }) => {
      if (rescanRequired) {
        if (!watchRescanTouches(activeBrowsePath, rootPath, folderGrouped)) return;
        setSilentRefreshTick((tick) => tick + 1);
        return;
      }
      if (changes.length === 0) {
        return;
      }
      const prev = lazyStateRef.current;
      if (prev.pathKey !== pathKey || prev.requestKey !== requestKey || prev.loadingFolders) {
        if (changes.some(change => pathInWatch(change.path, activeBrowsePath))) setSilentRefreshTick(t => t + 1);
        return;
      }
      const result = applyIncrementalFolderChanges(prev, activeBrowsePath, folderGrouped, changes);
      if (result.changed) {
        setLazyState((cur) => {
          if (cur.pathKey !== pathKey) {
            return cur;
          }
          const applied = applyIncrementalFolderChanges(cur, activeBrowsePath, folderGrouped, changes);
          if (!applied.changed) {
            return cur;
          }
          return {
            ...cur,
            entries: applied.entries,
            totalCount: applied.totalCount,
            recursiveCount: applied.recursiveCount,
          };
        });
      }
      if (result.updatedImageEntries.length > 0) {
        actions.requestFolderThumbnails(result.updatedImageEntries, folderTitleRef.current);
      }
      if (result.needsSilentReload) {
        setSilentRefreshTick((tick) => tick + 1);
      }
    });
  }, [actions, activeBrowsePath, folderGrouped, isLazyDirectory, pathKey, requestKey]);

  const lazyMatched = Boolean(pathKey) && lazyState.pathKey === pathKey;
  const lazyEntries = useMemo(
    () => (lazyMatched ? lazyState.entries : []),
    [lazyMatched, lazyState.entries],
  );
  const lazyTotalCount = lazyMatched ? lazyState.totalCount : 0;
  const lazyRecursiveCount = lazyMatched ? lazyState.recursiveCount : 0;
  const lazyLoading = Boolean(pathKey) && !lazyMatched;
  const loadingFolders = folderGrouped && (lazyLoading || (lazyMatched && lazyState.loadingFolders === true));

  const loadMore = useCallback(() => {
    if (
      !isLazyDirectory ||
      folderGrouped ||
      !requestKey ||
      !activeBrowsePath ||
      loadingMore ||
      !lazyMatched ||
      lazyEntries.length >= lazyTotalCount
    ) {
      return;
    }
    setLoadingMore(true);
    const pageLimit = isGrouped || hasCustomSort ? ORGANIZED_PAGE_SIZE : LAZY_PAGE_SIZE;
    void listFolderChildren(activeBrowsePath, lazyEntries.length, pageLimit)
      .then((page) => {
        setLazyState((prev) => {
          if (prev.pathKey !== pathKey || prev.requestKey !== requestKey || prev.entries.length !== lazyEntries.length) {
            return prev;
          }
          const seen = new Set(prev.entries.map((e) => e.id));
          const appended = page.entries.filter((e) => !seen.has(e.id));
          return {
            ...prev,
            entries: appended.length > 0 ? [...prev.entries, ...appended] : prev.entries,
            totalCount: page.totalCount,
            recursiveCount: page.totalRecursiveCount,
            loadingFolders: false,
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
    folderGrouped,
    hasCustomSort,
    isGrouped,
    isLazyDirectory,
    lazyEntries.length,
    lazyMatched,
    lazyTotalCount,
    loadingMore,
    pathKey,
    requestKey,
  ]);

  // When switching to non-default sort or grouping on a partially-loaded lazy folder,
  // top up to ORGANIZED_PAGE_SIZE so sorting/grouping covers the directory cleanly.
  const topUpRequestRef = useRef('');
  useEffect(() => {
    if (
      !isLazyDirectory ||
      folderGrouped ||
      !(isGrouped || hasCustomSort) ||
      !activeBrowsePath ||
      !requestKey ||
      !lazyMatched ||
      loadingMore ||
      lazyEntries.length >= lazyTotalCount ||
      lazyEntries.length >= ORGANIZED_PAGE_SIZE
    ) {
      return;
    }
    const topUpKey = `${requestKey}::${lazyEntries.length}`;
    if (topUpRequestRef.current === topUpKey) {
      return;
    }
    topUpRequestRef.current = topUpKey;
    let cancelled = false;
    const remaining = ORGANIZED_PAGE_SIZE - lazyEntries.length;
    void listFolderChildren(activeBrowsePath, lazyEntries.length, remaining)
      .then((page) => {
        if (cancelled) return;
        setLazyState((prev) => {
          if (prev.pathKey !== pathKey) {
            return prev;
          }
          const seen = new Set(prev.entries.map((e) => e.id));
          const appended = page.entries.filter((e) => !seen.has(e.id));
          return {
            ...prev,
            entries: appended.length > 0 ? [...prev.entries, ...appended] : prev.entries,
            totalCount: page.totalCount,
            recursiveCount: page.totalRecursiveCount,
            loadingFolders: false,
          };
        });
      })
      .catch(() => {
        if (topUpRequestRef.current === topUpKey) {
          topUpRequestRef.current = '';
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeBrowsePath,
    folderGrouped,
    hasCustomSort,
    isGrouped,
    isLazyDirectory,
    lazyEntries.length,
    lazyMatched,
    lazyTotalCount,
    listFolderChildren,
    loadingMore,
    pathKey,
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
  // Passing all visible image entries lets `lazyThumbStore.filterUnrequested` skip fresh
  // items in O(1) while catching stale/modified `mtimeMs` entries cleanly.
  const handleVisibleItemsChange = useCallback(
    (visible: readonly CanvasItem[]) => {
      const needed: IndexedEntrySummary[] = [];
      for (const child of visible) {
        if (child.kind !== 'image') {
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
    if (!countsReady || sizePolicy !== 'auto' || paneOpen || workbenchPane || folderGrouped) {
      return;
    }
    actions.applyFolderAutoSize(item.id, totalCount);
  }, [actions, countsReady, folderGrouped, item.id, sizePolicy, totalCount, paneOpen, workbenchPane]);

  const mainItems = useMemo(() => pane?.filterMain(previewList) ?? previewList, [pane, previewList]);
  const mainCount = totalCount - (previewList.length - mainItems.length);
  // Keep subfolders and files unified, applying S2 folding when active.
  const { heroChild, displayItems: unsortedItems } = useMemo(() => {
    const visible = intelView?.hiddenRelPaths.size ? mainItems.filter((child) => {
      const rel = toRelPath(intelRootPath, child.sourcePath);
      return isFolderItem(child) || !rel || !intelView.hiddenRelPaths.has(rel) || (framedVersions&&!!membership.lookup(child));
    }) : mainItems;
    const hero =
      item.metadata.proportional === true
        ? visible.find((c) => !isFolderItem(c) && (!framedVersions||!membership.lookup(c)) && c.metadata.hero === true) ??
          visible.find((c) => c.kind === 'image' && (!framedVersions||!membership.lookup(c))) ??
          null
        : visible.find((c) => !isFolderItem(c) && (!framedVersions||!membership.lookup(c)) && c.metadata.hero === true) ?? null;
    return { heroChild: hero, displayItems: hero ? visible.filter((c) => c.id !== hero.id) : visible };
  }, [intelRootPath, intelView, item.metadata.proportional, mainItems, framedVersions, membership]);

  const displayItems = useMemo(() => {
    const base = explicitSort || isGrouped ? sortFolderItems(unsortedItems, sortBy, sortDir) : unsortedItems;
    if (workbenchPane && !isGrouped) {
      const savedOrder = readGridOrder(item.metadata.gridItemOrder);
      if (savedOrder.length > 0) {
        return applyGridOrder(base, fileKey, savedOrder);
      }
    }
    return base;
  }, [workbenchPane, explicitSort, isGrouped, unsortedItems, sortBy, sortDir, item.metadata.gridItemOrder]);

  const groupSession = `${gridSession}::${activeBrowsePath}::${groupBy}`;
  const [groupUiState, setGroupUiState] = useState<{
    session: string;
    closed: string[];
    limit: number;
  }>({ session: groupSession, closed: [], limit: GROUP_RENDER_STEP });
  const closedGroups = useMemo(
    () => (groupUiState.session === groupSession ? groupUiState.closed : []),
    [groupUiState, groupSession],
  );
  const groupLimit = groupUiState.session === groupSession ? groupUiState.limit : GROUP_RENDER_STEP;

  const groupedBuckets = useMemo<FolderItemGroup[]>(
    () => (isGrouped ? groupFolderItems(displayItems, groupBy, activeBrowsePath || item.sourcePath) : []),
    [isGrouped, displayItems, groupBy, activeBrowsePath, item.sourcePath],
  );

  const toggleGroupCollapsed = useCallback(
    (key: string) => {
      setGroupUiState((prev) => {
        const baseClosed = prev.session === groupSession ? prev.closed : [];
        const baseLimit = prev.session === groupSession ? prev.limit : GROUP_RENDER_STEP;
        const nextClosed = baseClosed.includes(key)
          ? baseClosed.filter((k) => k !== key)
          : [...baseClosed, key];
        return { session: groupSession, closed: nextClosed, limit: baseLimit };
      });
    },
    [groupSession],
  );

  const handleToggleAllGroups = useCallback(() => {
    setGroupUiState((prev) => {
      const baseClosed = prev.session === groupSession ? prev.closed : [];
      const baseLimit = prev.session === groupSession ? prev.limit : GROUP_RENDER_STEP;
      return {
        session: groupSession,
        closed: baseClosed.length > 0 ? [] : groupedBuckets.map((b) => b.key),
        limit: baseLimit,
      };
    });
  }, [groupSession, groupedBuckets]);

  const visibleGroupedSlice = useMemo(() => {
    if (!isGrouped) return [];
    const out: CanvasItem[] = [];
    let remaining = groupLimit;
    for (const bucket of groupedBuckets) {
      if (remaining <= 0) break;
      if (closedGroups.includes(bucket.key)) continue;
      const slice = bucket.items.slice(0, remaining);
      remaining -= slice.length;
      for (const child of slice) out.push(child);
    }
    return out;
  }, [isGrouped, groupedBuckets, closedGroups, groupLimit]);

  useEffect(() => {
    if (isGrouped && visibleGroupedSlice.length > 0) {
      handleVisibleItemsChange(visibleGroupedSlice);
    }
  }, [isGrouped, visibleGroupedSlice, handleVisibleItemsChange]);

  const flatDisplayItems = isGrouped ? visibleGroupedSlice : displayItems;
  const browseItems = useMemo(
    () => {
      const ordered=framedVersions?versionBlocks(flatDisplayItems,membership).flatMap(block=>block.files):flatDisplayItems;
      return heroChild?[heroChild,...ordered]:ordered;
    },
    [heroChild, flatDisplayItems,framedVersions,membership],
  );
  const referenceMarker=folderReferenceMarker(item,actions.getCanvasRootPath?.());
  const externalReference=referenceMarker==='external';
  const folderUnavailable=(!!workbenchPane||externalReference)&&(!!pathStatus||(lazyMatched&&!!lazyState.readError));
  const focusItems=useMemo(()=>pane?.getPaneItems?.(previewList,resolvePreview)??EMPTY_FOCUS_ITEMS,[pane,previewList,resolvePreview]);
  const orderedFocusItems=useMemo(()=>{
    const base = explicitSort ? sortFolderItems(focusItems, sortBy, sortDir) : focusItems;
    if (workbenchPane) {
      const savedOrder = readGridOrder(item.metadata.gridItemOrder);
      if (savedOrder.length > 0) {
        const ordered=applyGridOrder(base, fileKey, savedOrder);
        return framedVersions?versionBlocks(ordered,membership).flatMap(block=>block.files):ordered;
      }
    }
    return framedVersions?versionBlocks(base,membership).flatMap(block=>block.files):base;
  },[focusItems,explicitSort,sortBy,sortDir,workbenchPane,item.metadata.gridItemOrder,framedVersions,membership]);
  const grid=useFolderGrid(item,browseItems,actions,!!workbenchPane&&!folderUnavailable,loadMore,isLazyDirectory&&!folderGrouped&&lazyEntries.length<lazyTotalCount,orderedFocusItems);
  const marqueeScope=JSON.stringify([gridSession,item.sourcePath,activeBrowsePath,viewMode,groupBy,sortBy,sortDir,
    closedGroups,item.metadata.gridItemOrder,versionDisplay,item.metadata.workingOpen,item.metadata.workingHeight,gridMetrics.size,
    item.size.width,item.size.height,folderUnavailable,Boolean(workbenchPane)]);
  const marqueeLive=useRef({grid,scope:marqueeScope,folderUnavailable});
  useLayoutEffect(()=>{marqueeLive.current={grid,scope:marqueeScope,folderUnavailable};},[grid,marqueeScope,folderUnavailable]);
  useLayoutEffect(()=>{
    const root=wheelRoot.current;if(!root)return;
    return bindMarqueeSelection(root,{
      resolveViewport:event=>marqueeLive.current.folderUnavailable||root.closest('[data-wb-relations-active="true"]')
        ?null:folderMarqueeViewport(root,event),
      itemSelector:'[data-grid-key]',
      itemKey:el=>el.dataset.gridKey,
      getSelection:()=>marqueeLive.current.grid.selectedSet,
      onSelectionChange:(keys,viewport,phase)=>marqueeLive.current.grid.marquee(keys,Boolean(viewport.closest('[data-working-folder]')),phase),
      scope:()=>marqueeLive.current.scope,
    });
  },[]);
  const isLensDimmed = Boolean(
    intelView?.activeMaterialLens && intelView.lensMatchedRelPaths.size === 0,
  );

  // Dynamic count of items NOT currently shown in the folder node's visible area.
  const heroVisibleCount = heroChild ? 1 : 0;
  const foldedGroupedCount = useMemo(
    () =>
      isGrouped
        ? groupedBuckets
            .filter((bucket) => closedGroups.includes(bucket.key))
            .reduce((sum, bucket) => sum + bucket.items.length, 0)
        : 0,
    [isGrouped, groupedBuckets, closedGroups],
  );
  const shownCount = isGrouped
    ? Math.min(totalCount, heroVisibleCount + visibleGroupedSlice.length + foldedGroupedCount)
    : viewMode === 'grid' || viewMode === 'list'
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

  const isFocused = actions.focusedContainerId === item.id || actions.focusedFolderId === item.id;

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
    const independentlyShown=framedVersions&&!!membership.lookup(child);
    const highlighted = matching(rel) || (!independentlyShown&&members.some((p) => intelView.hiddenRelPaths.has(p) && matching(p)));
    const status = intelView.fileStatusByRelPath.get(rel);
    const stage = status?.stage ?? intelView.stage;
    const count = members.filter((m) => m !== rel).length;
    const stacked = !independentlyShown&&members.some((m) => intelView.hiddenRelPaths.has(m));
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
        {groupName + ' ' + (count + 1) + (stacked ? '' : ' · 已展开')} <ChevronDownIcon size={14} />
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
        data-project-folder={child.kind === 'folder' ? child.sourcePath ?? '' : undefined}
        data-expanded={expanded ? 'true' : undefined}
        data-linked={highlighted || undefined}
        data-stacked={isStacked ? 'true' : undefined}
        title={title}
        {...grid.attrs(child)}
        onContextMenu={event=>grid.contextMenu(child,event)}
        role="option"
        aria-selected={grid.visibleSelectedSet.has(fileKey(child))}
        tabIndex={0}
        onKeyDown={event=>grid.keydown(child,event,viewMode==='grid'?viewportStats.columns:1)}
        onPointerDown={(event) => grid.start(child,event)}
        onClick={(event) => grid.click(child,event)}
        onDoubleClick={(event) => handleChildDoubleClick(child, event)}
      >
        <div className="fl-rf-folder-tile-thumb-wrap">
          <div className="fl-rf-folder-tile-thumb">
          {isStacked && covers ? (
            <FileCoverFlow canvasWheelBoundary variant="mini" items={covers}
              cover={path => ({id:path, name:path.split('/').pop() ?? path, url:previewUrls.get(path)})}/>
          ) : isSubFolder ? (
            <span className="fl-rf-folder-fallback fl-rf-folder-fallback--folder">
              <CanvasSubFolderThumb folder={child} listChildren={listSilentChildren} />
            </span>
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
              <FileThumbFallback isDir={false} name={child.title} />
            </span>
          )}
          {progress}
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
        <MiddleEllipsis className="fl-rf-folder-tile-name" text={child.title}/>
        {button ? <div className="fl-rf-folder-tile-footer">{button}</div> : null}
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
        data-project-folder={child.kind === 'folder' ? child.sourcePath ?? '' : undefined}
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
        role="option"
        aria-selected={grid.visibleSelectedSet.has(fileKey(child))}
        tabIndex={0}
        onKeyDown={event=>grid.keydown(child,event,viewMode==='grid'?viewportStats.columns:1)}
        onPointerDown={(event) => grid.start(child,event)}
        onClick={(event) => grid.click(child,event)}
        onDoubleClick={(event) => handleChildDoubleClick(child, event)}
      >
        <span className="fl-rf-folder-list-thumb">
          {isSubFolder ? (
            <span className="fl-rf-folder-fallback fl-rf-folder-fallback--folder">
              <CanvasSubFolderThumb folder={child} listChildren={listSilentChildren} compact size={18} />
            </span>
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
              <FileThumbFallback isDir={false} name={child.title} size={18} />
            </span>
          )}
        </span>
        <MiddleEllipsis className="fl-rf-folder-list-name" text={child.title}/>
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
            cardData={grid.attrs}
            revealId={grid.reveal?items.find(f=>fileKey(f)===grid.reveal)?.id:undefined}
            onChoose={(child,event) => {
              if(!workbenchPane||!event?.currentTarget.closest('[data-wb-relations-active="true"]'))grid.choose(child,event);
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
            <PanelRightIcon size={13} aria-hidden="true" />在右侧浏览 ({countForStack})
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

    if(framedVersions) return <VersionFrameGrid items={items} membership={membership}
      size={gridMetrics.size} rowHeight={gridMetrics.rowHeight} gap={gridMetrics.gap}
      reveal={grid.reveal} renderItem={child=>renderTile(child,'',renderAction?.(child))}
      onVisibleItemsChange={handleVisibleItemsChange} onViewportStatsChange={options?.onViewportStats}
      onEndReached={options?.onEnd}
      initialScrollTop={options?.scroll?.initialScrollTop??(options?.onViewportStats?workbenchPane?.scrollTop:undefined)}
      onScrollTopChange={options?.scroll?.onScrollTopChange??(options?.onViewportStats&&workbenchPane?(top)=>actions.folderWorkbench?.recordScroll(item.id,top):undefined)} />;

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

  const renderGroupedView = (
    buckets: readonly FolderItemGroup[],
    renderAction?: (child: CanvasItem) => ReactNode,
  ) => {
    if (buckets.length === 0) {
      return null;
    }
    let remaining = groupLimit;
    return (
      <div
        className="fl-rf-folder-grouped"
        onScroll={(event) => {
          const el = event.currentTarget;
          if (el.scrollTop + el.clientHeight > el.scrollHeight - 240) {
            setGroupUiState((prev) => {
              const baseClosed = prev.session === groupSession ? prev.closed : [];
              const baseLimit = prev.session === groupSession ? prev.limit : GROUP_RENDER_STEP;
              if (baseLimit >= displayItems.length) return prev;
              return { session: groupSession, closed: baseClosed, limit: baseLimit + GROUP_RENDER_STEP };
            });
            if (isLazyDirectory && !folderGrouped && lazyEntries.length < lazyTotalCount) {
              loadMore();
            }
          }
        }}
      >
        {buckets.map((bucket) => {
          if (bucket.items.length === 0) return null;
          const folded = closedGroups.includes(bucket.key);
          if (!folded && remaining <= 0) return null;
          const slice = folded ? [] : bucket.items.slice(0, remaining);
          remaining -= slice.length;
          return (
            <section
              key={bucket.key}
              className="fl-rf-folder-group-section"
              data-folder-group={bucket.key}
            >
              <button
                type="button"
                className="fl-rf-folder-group-heading nodrag nopan"
                aria-expanded={!folded}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleGroupCollapsed(bucket.key);
                }}
              >
                <span className="fl-rf-folder-group-caret" aria-hidden="true">
                  {folded ? <ChevronRightIcon size={14} /> : <ChevronDownIcon size={14} />}
                </span>
                <span className="fl-rf-folder-group-title">{bucket.title}</span>
                <span className="fl-rf-folder-group-meta">
                  · {bucket.items.length}
                  {bucket.totalBytes > 0 ? ` · ${formatFileSize(bucket.totalBytes)}` : ''}
                </span>
              </button>
              {!folded && slice.length > 0 ? (
                viewMode === 'list' ? (
                  <div className="fl-rf-folder-list fl-rf-folder-list--grouped">
                    {slice.map((child) => renderListRow(child, renderAction?.(child)))}
                  </div>
                ) : viewMode === 'stack' ? (
                  <div className="fl-rf-folder-stack fl-rf-folder-stack--grouped">
                    <FileCoverFlow
                      canvasWheelBoundary
                      variant="compact"
                      cardClass="fl-rf-folder-stack-card nodrag nopan"
                      items={slice}
                      cover={(child) => ({
                        id: child.id,
                        name: child.title,
                        url: child.displayUrl,
                        format: isFolderItem(child) ? '目录' : getFormatBadge(child)?.label,
                      })}
                      onVisible={handleVisibleItemsChange}
                      cardData={grid.attrs}
                      revealId={grid.reveal ? slice.find((f) => fileKey(f) === grid.reveal)?.id : undefined}
                      onChoose={(child, event) => {
                        if(!workbenchPane||!event?.currentTarget.closest('[data-wb-relations-active="true"]'))grid.choose(child,event);
                      }}
                      onContextMenu={grid.contextMenu}
                      onOpen={handleChildDoubleClick}
                      onDragFile={(child, event) => grid.start(child, event)}
                      renderOverlay={(child) => {
                        const { button, progress, highlighted } = filePresentation(child);
                        return (
                          <>
                            {highlighted && <span className="fl-cover-linked" data-linked="true" />}
                            {progress}
                            {button}
                            {renderAction?.(child)}
                          </>
                        );
                      }}
                    />
                  </div>
                ) : viewMode === 'free' ? (
                  <div className="fl-rf-folder-free">
                    {slice.map((child, idx) =>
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
                ) : viewMode === 'equal' ? (
                  <div className="fl-rf-folder-equal">
                    {slice.map((child) =>
                      renderTile(child, 'fl-rf-folder-tile--equal', renderAction?.(child)),
                    )}
                  </div>
                ) : viewMode === 'masonry' ? (
                  <div className="fl-rf-folder-masonry">
                    {slice.map((child, idx) =>
                      renderTile(
                        child,
                        idx % 2 === 0 ? 'fl-rf-folder-tile--tall' : 'fl-rf-folder-tile--short',
                        renderAction?.(child),
                      ),
                    )}
                  </div>
                ) : (
                  <div className="fl-rf-folder-grid fl-rf-folder-grid--grouped">
                    {slice.map((child) => renderTile(child, '', renderAction?.(child)))}
                  </div>
                )
              ) : null}
            </section>
          );
        })}
      </div>
    );
  };

  const topPane=Boolean(!folderUnavailable&&pane?.placement==='top');
  const folderChrome=<>
          <div className="fl-rf-folder-header">
            <span className="fl-rf-folder-icon">
              <FolderIcon size={15} />
            </span>
            <MiddleEllipsis text={item.title} className={'fl-rf-folder-title'+(workbenchPane?' fl-workbench-handle nodrag nopan':'')} title={workbenchPane ? item.title+' · '+workbenchPane.path+' · 拖动标题移动分区（不移动文件）' : item.title+(item.sourcePath&&item.sourcePath!==item.title?' · '+item.sourcePath:'')}
              tabIndex={workbenchPane?0:undefined}
              onKeyDown={workbenchPane?event=>{if(event.key==='Escape'){event.stopPropagation();actions.folderWorkbench?.cancelDrag();}}:undefined}
              onPointerDown={workbenchPane?event=>actions.startWorkbenchDrag?.(item,event):undefined}/>
            {workbenchPane && (
              <span className="fl-workbench-source" title={workbenchPane.path}>
                {appearance && <span className="fl-workbench-depth">{appearance.depthLabel}</span>}
                <span className="fl-workbench-path">{workbenchPane.path}</span>
              </span>
            )}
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
                <SettingsIcon className="fl-folder-compact-glyph" size={10} aria-hidden="true" />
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
                <LinkIcon className="fl-folder-compact-glyph" size={10} aria-hidden="true" />{intelView.crossDirPairCount}对
              </button>
            ) : null}
            {totalCount > 0 ? (
              <span
                className="fl-rf-folder-count"
                title={
                  hiddenCount > 0
                    ? `显示 ${Math.max(0,totalCount-hiddenCount)} / ${totalCount} 项（已折叠 ${hiddenCount} 项）`
                    : recursiveTotal > totalCount
                      ? `当前层 ${totalCount} 项（含子目录共 ${recursiveTotal} 项）`
                      : `${totalCount} 个子项`
                }
              >
                {intelView?.activeMaterialLens
                  ? `透镜 ${intelView.lensMatchedRelPaths.size}/${totalCount}`
                  : hiddenCount > 0
                    ? `${Math.max(0, totalCount - hiddenCount)}/${totalCount}`
                    : recursiveTotal > totalCount
                      ? `${totalCount}/${recursiveTotal}`
                      : totalCount}
              </span>
            ) : null}
            <div className="fl-rf-folder-header-actions nodrag nopan">
              <details
                ref={displayDisclosure}
                onToggle={event=>setDisplayOpen(event.currentTarget.open)}
                className="fl-folder-display nodrag nopan nowheel"
                onBlur={event => {
                  if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
                    event.currentTarget.open = false;
                  }
                }}
                onPointerDown={event => event.stopPropagation()}
                onMouseDownCapture={event => {
                  // The canvas can suppress native mouse focus; preserve keyboard ownership
                  // after clicking an inner button (e.g. the sort direction toggle).
                  const button = event.target instanceof Element ? event.target.closest('button') : null;
                  if (button && !button.disabled) button.focus({ preventScroll: true });
                }}
                onMouseDown={event => event.stopPropagation()}
                onClick={event => event.stopPropagation()}
                onDoubleClick={event => event.stopPropagation()}
                onKeyDownCapture={event => {
                  if (event.key !== 'Escape' || !event.currentTarget.open) return;
                  event.preventDefault();
                  event.stopPropagation();
                  closeFolderDisplayDisclosure(event.currentTarget);
                }}
                onKeyDown={event => event.stopPropagation()}
              >
                <summary aria-label={'排列与显示 ' + item.title} title="排列与显示：排序、分组、版本显示和缩略图">
                  <SettingsIcon size={15} aria-hidden="true" />
                  <span className="fl-folder-display-label">排列与显示</span>
                </summary>
                <div className="fl-folder-display-meta">
                  {isGrouped && <span className="fl-folder-display-group">{FOLDER_GROUP_LABELS[groupBy]}</span>}
                  {loadingFolders && groupBy === 'folder' && <span role="status">读取中…</span>}
                  {workbenchPane && !isGrouped && item.metadata.gridItemOrder ? (
                    <span>手动排序</span>
                  ) : explicitSort || isGrouped ? (
                    <span className="fl-folder-display-sort">
                      {FOLDER_SORT_LABELS[sortBy]}
                      {sortDir === 'asc' ? <ArrowUpIcon size={12} /> : <ArrowDownIcon size={12} />}
                    </span>
                  ) : null}
                  <FolderOrganizeControls
                    id={item.id}
                    title={item.title}
                    groupBy={groupBy}
                    sortBy={sortBy}
                    sortDir={sortDir}
                    hasCollapsedGroups={closedGroups.length > 0}
                    canToggleAllGroups={groupedBuckets.length > 0}
                    loadingFolders={loadingFolders}
                    disabled={isItemLocked(item) || folderUnavailable}
                    onGroupByChange={handleGroupByChange}
                    onSortByChange={handleSortByChange}
                    onSortDirChange={handleSortDirChange}
                    onToggleAllGroups={handleToggleAllGroups}
                  />
                  <span className="fl-folder-organize nodrag nopan" onPointerDown={event=>event.stopPropagation()}
                    onMouseDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()}>
                    <LayersIcon size={11} aria-hidden="true" /><select className="fl-folder-organize-select" aria-label="版本显示" data-folder-version-display={item.id}
                      title={viewMode!=='grid'||isGrouped?'同框展开仅用于未分组的网格视图；其他排列保留原折叠方式':'版本与相关文件可折叠为一张卡，或在统一边框中分别显示'}
                      value={versionDisplay} disabled={isItemLocked(item)||folderUnavailable||viewMode!=='grid'||isGrouped}
                      onChange={event=>actions.updateItemMetadata(item.id,{[FOLDER_VERSION_DISPLAY_KEY]:event.target.value})}>
                      <option value="folded">版本折叠</option><option value="framed">同框展开</option>
                    </select>
                  </span>
                  {viewMode==='grid'?<FolderGridSizeSlider key={gridSession} id={item.id} title={item.title}
                    persisted={persistedGridSize} value={gridSize} effective={gridMetrics.size}
                    disabled={isItemLocked(item)||folderUnavailable}
                    onPreview={previewGridSize} onCommit={saveGridSize}/>:null}
                </div>
              </details>
              {item.kind==='folder' && item.sourcePath && actions.folderWorkbench ? (
                <button type="button" className="fl-rf-folder-mode-btn fl-workbench-handle nodrag nopan"
                  data-workbench-handle={item.id} aria-label={workbenchPane?'移动分区 '+item.title:'加入主容器 '+item.title}
                  title={workbenchPane?'拖动移动或交换分区':'点击加入主容器，或拖放选择分区位置'}
                  onPointerDown={event=>actions.startWorkbenchDrag?.(item,event)}
                  onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();actions.folderWorkbench?.cancelDrag();}}}
                  onClick={event=>{event.stopPropagation();if(event.detail===0&&!workbenchPane)actions.folderWorkbench?.add(item);}}
                >{workbenchPane?<GripVerticalIcon size={15} />:<><FolderInputIcon size={11} aria-hidden="true" />入容器</>}</button>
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
                <MinusIcon size={14} />
              </button>
              <button
                type="button"
                className={isFocused ? 'fl-rf-folder-mode-btn is-active' : 'fl-rf-folder-mode-btn'}
                title={isFocused ? '退出聚焦' : '聚焦'}
                aria-label={isFocused ? '退出聚焦' : '聚焦'}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={handleToggleFocus}
              >
                {isFocused ? <XIcon size={11} aria-hidden="true" />: <EyeIcon size={11} aria-hidden="true" />}{isFocused ? '退出' : '聚焦'}
              </button>
              </>}
            </div>
          </div>
  </>;
  const renderedPane=!folderUnavailable&&pane?.render({
          item, actions, previews: previewList, resolvePreview, documentEpoch:actions.getGridProject?.(),
          renderKindIcon: (kind, size) => <NodeKindIcon kind={kind} size={size} />,
          renderCollection: (items, renderAction,scroll) => {
            const base = explicitSort ? sortFolderItems(items, sortBy, sortDir) : items;
            const ordered = workbenchPane && readGridOrder(item.metadata.gridItemOrder).length > 0
              ? applyGridOrder(base, fileKey, readGridOrder(item.metadata.gridItemOrder))
              : base;
            return renderCollectionView(ordered, items.length, { renderAction, scroll });
          },
        });

  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      className={workbenchPane ? 'fl-rf-workbench-pane' + (referenceMarker ? ' fl-rf-workbench-pane--' + referenceMarker : '') : undefined}
      style={workbenchPane && appearance ? { '--fl-wb-accent': appearance.accent, '--fl-wb-border': appearance.border } as CSSProperties : undefined}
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
            {!folderUnavailable && selected && actions.canFocusFolderBrowser?.(item.id) ? (
              <button
                type="button"
                className="fl-rf-toolbar-btn"
                data-testid="focus-folder-toolbar"
                title={isFocused ? '关闭悬浮聚焦浏览器' : '聚焦此文件夹，在悬浮窗口浏览真实目录'}
                aria-label={isFocused ? `退出聚焦 ${item.title}` : `聚焦 ${item.title}`}
                aria-pressed={isFocused}
                onMouseDown={event=>event.stopPropagation()}
                onClick={event=>{
                  if (actions.canFocusFolderBrowser?.(item.id)) handleToggleFocus(event);
                  else stopNodeEvent(event);
                }}
              >
                {isFocused ? <XIcon size={11} aria-hidden="true"/> : <EyeIcon size={11} aria-hidden="true"/>}
                {isFocused ? '退出聚焦' : '聚焦'}
              </button>
            ) : null}
            <FolderBrowserToolbarAction item={item} selected={selected}/>
            <label className="fl-rf-icon-field"><GridIcon size={11} aria-hidden="true" /><select aria-label="显示方式" title="文件夹显示方式" value={viewMode}
              className="fl-rf-toolbar-btn nodrag nopan" disabled={isItemLocked(item)}
              onMouseDown={event=>event.stopPropagation()}
              onChange={event=>actions.updateItemMetadata(item.id,{viewMode:event.target.value})}>
              <option value="grid">网格</option>
              <option value="list">列表</option>
              <option value="stack">封面浏览</option>
              <option value="equal">等宽</option>
              <option value="masonry">瀑布流</option>
              <option value="free">自由排列</option>
            </select></label>
            {!workbenchPane?<button
              type="button"
              className="fl-rf-toolbar-btn"
              title={`按直接条目数 (${totalCount} 项) 恢复自动分档尺寸 (${activeTier.width}×${activeTier.height})`}
              aria-label={`适应内容大小 ${item.title}`}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleFitToContent}
            >
              <MinimizeIcon size={11} aria-hidden="true" />适应内容大小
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
                <ChevronUpIcon size={11} aria-hidden="true" />收起
              </button>
            ) : null}
          </>
        }
      >
        <div ref={wheelRoot} className="fl-rf-folder-split"
          data-folder-blank-marquee={!folderUnavailable?true:undefined}
          data-project-folder={folderUnavailable ? '' : workbenchPane?.path ?? item.sourcePath ?? ''}
          tabIndex={-1}
          onKeyDown={event=>{
            if(!(event.target instanceof HTMLElement)||!event.target.matches('.fl-rf-folder-split,.fl-rf-folder-content,.fl-rf-folder-empty,[data-grid-key]'))return;
            if(grid.quickLook(event))return;
            if(event.target.matches('[data-grid-key]'))return;
            if(event.key==='Escape'&&grid.selectedSet.size){event.stopPropagation();grid.clear();return;}
            if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'){
              event.preventDefault();event.stopPropagation();grid.selectAll(Boolean(event.target.closest('[data-working-folder]')));return;
            }
            if(grid.selectedSet.size&&(['Delete','Backspace','F2'].includes(event.key)||
              ((event.ctrlKey||event.metaKey)&&['c','v','x','d'].includes(event.key.toLowerCase()))))event.stopPropagation();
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
        <div data-folder-pane-main={pane&&!folderUnavailable?item.id:undefined} data-grid-drop-folder={!folderUnavailable&&item.sourcePath?item.id:undefined} data-stage={intelView?.stage} className={isLensDimmed ? 'fl-rf-folder-body is-lens-dimmed' : 'fl-rf-folder-body'}>
          {!topPane&&folderChrome}
          {!folderUnavailable && grid.selectedSet.size>0 ? <div className="fl-grid-selection nodrag nopan" aria-label="文件选择操作">
            <span aria-live="polite">已选 {grid.selectedSet.size} 项</span>
            {grid.nativeFile&&actions.accessOriginalFile?<><button aria-label="打开原文件" title="使用系统默认应用打开" type="button"
              onClick={e=>{e.stopPropagation();if(grid.nativeFile)actions.accessOriginalFile?.(item.id,grid.nativeFile,'open');}}><ExternalLinkIcon size={10} aria-hidden="true" />打开</button>
              <button aria-label="在资源管理器中显示" title="在资源管理器中显示位置" type="button"
              onClick={e=>{e.stopPropagation();if(grid.nativeFile)actions.accessOriginalFile?.(item.id,grid.nativeFile,'reveal');}}><FolderOpenIcon size={10} aria-hidden="true" />位置</button></>:null}
            {grid.nativeFiles.length>0&&grid.nativeFiles.every(physicalFile)&&actions.exportOriginalFile?<button type="button" draggable
              title="按住拖到其他程序，原文件保留在原位置" aria-label="拖出原文件"
              onPointerDown={e=>e.stopPropagation()}
              onDragStart={e=>{e.preventDefault();e.stopPropagation();actions.exportOriginalFile?.(item.id,grid.nativeFiles);}}><ExternalLinkIcon size={10} aria-hidden="true" />拖出原文件</button>:null}
            <button type="button" aria-label="清除文件选择" onClick={e=>{e.stopPropagation();grid.clear();}}><XIcon size={10} aria-hidden="true" />清除</button>
          </div>:null}
          {folderUnavailable ? <div className="fl-rf-folder-empty nodrag nopan" tabIndex={-1} role="status" data-workbench-path-status={pathStatus??'unavailable'}>
            <span>{pathStatus==='unverified'?'目录路径待确认，已保留原引用':'目录暂不可用，已保留引用'}</span>
            <small title={workbenchPane?.path??item.sourcePath??undefined}>{workbenchPane?.path??item.sourcePath}</small>
            <button type="button" className="fl-btn nodrag nopan" disabled={retrying}
              onClick={()=>{if(workbenchPane&&workbench){setRetrying(true);void workbench.retryPath(item.id).finally(()=>setRetrying(false));}
                else actions.updateItemMetadata(item.id,{scanRevision:scanRevision+1});}}>
              <RotateCwIcon size={13} aria-hidden="true" />{retrying?'正在检查…':'重新检查路径'}</button>
          </div> : mainCount === 0 || previewList.length === 0 ? (
            <div className="fl-rf-folder-empty nodrag nopan" tabIndex={-1}>
              {lazyLoading || loadingFolders ? (
                <span>{folderGrouped ? '正在读取子文件夹…' : '正在读取当前目录…'}</span>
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
            <div role="listbox" aria-label={item.title+' 文件网格'} tabIndex={-1}
              aria-multiselectable className="fl-rf-folder-content nodrag nopan">
              {/* Proportional Hero Asset */}
              {heroChild ? (
                <div className="fl-rf-folder-hero">
                  {renderTile(heroChild, 'fl-rf-folder-tile--hero')}
                </div>
              ) : null}

              {/* Unified Cards Area (grouped sections or virtualized flat list/grid) */}
              {isGrouped
                ? renderGroupedView(groupedBuckets)
                : renderCollectionView(displayItems, mainCount, {
                    onViewportStats: handleViewportStatsChange,
                    onEnd: isLazyDirectory && !folderGrouped && lazyEntries.length<lazyTotalCount ? loadMore : undefined,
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
              <PanelRightIcon size={11} aria-hidden="true" />{loadingMore
                ? '正在加载更多…'
                : `当前视野外还有 ${notVisibleCount} 项 · 滚动或在右侧浏览`}
            </button>
          ) : !isGrouped &&
            (viewMode === 'grid' || viewMode === 'list') &&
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
