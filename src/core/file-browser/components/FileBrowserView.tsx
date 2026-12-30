import { archiveCollection } from '../../file-tools/externalDrop';
import { Columns2Icon, FileTextIcon, ImageIcon, LayersIcon, MoreHorizontalIcon, ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, LayoutDashboardIcon, LayoutGridIcon } from '@shared/icons';
import { createPortal } from 'react-dom';
import { FileBrowserSearchField } from './FileBrowserSearchField';
import { CommandMenu } from '../../shell/WorkspaceControls';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { extensions, shortcuts, selectExtension } from '../../services/filePreferences';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import {
  CATEGORY_LABELS,
  collator,
  defaultNormalizePath,
  formatFileDate,
  formatFileShortDate,
  formatFileSize,
  getFileStem,
} from '../logic/format';
import {
  groupItemsByCategory,
  groupItemsByNameInitial,
  groupItemsByTime,
} from '../logic/grouping';
import { matchQuery, tryParseQueryExpression } from '../logic/query';
import {
  FILE_BROWSER_DRAG_MIME,
  type FileBrowserGroupBy,
  type FileBrowserItem,
  type FileBrowserSortDir,
  type FileBrowserSortField,
  type FileBrowserViewMode,
  type FileBrowserViewProps,
} from '../types';
import { AddressBreadcrumbBar, type AddressBreadcrumbBarHandle } from './AddressBreadcrumbBar';
import { FileBrowserThumb } from './FileBrowserThumb';
import { canDragToWindows, dragPaths } from '../../file-tools/nativeDrag';
import { useBrowserDrag } from './useBrowserDrag';
import { isBrowserBackground, useBrowserMarquee } from './useBrowserMarquee';
import { marqueeScrollbarHit } from '@shared/marqueeSelection';
import '../file-browser.css';

const DEFAULT_VIEWS: readonly FileBrowserViewMode[] = [
  'details',
  'grid',
  'masonry',
  'justified',
  'list',
];
const VIEW_LABELS: Readonly<Record<FileBrowserViewMode, string>> = {
  details: '详情',
  grid: '网格',
  masonry: '瀑布流',
  justified: '等高',
  list: '列表',
};

const DEFAULT_GROUPS: readonly FileBrowserGroupBy[] = [
  'none',
  'time',
  'type',
  'name',
  'folder',
];
const GROUP_LABELS: Readonly<Record<FileBrowserGroupBy, string>> = {
  browse: '逐级浏览',
  folder: '按文件夹分组',
  time: '按时间分组',
  type: '按类型分组',
  name: '按名称分组',
  none: '不分组',
};

const SORT_LABELS: Readonly<Record<FileBrowserSortField, string>> = {
  name: '名称',
  mtime: '时间',
  type: '类型',
  size: '大小',
};

function ViewModeGlyph({ mode }: { mode: FileBrowserViewMode }) {
  const Icon = { details: FileTextIcon, list: Columns2Icon, grid: LayoutGridIcon,
    masonry: LayoutDashboardIcon, justified: ImageIcon }[mode];
  return <Icon size={15} aria-hidden="true" />;
}

function compareItems(
  a: FileBrowserItem,
  b: FileBrowserItem,
  sortBy: FileBrowserSortField,
  sortDir: FileBrowserSortDir,
): number {
  // Directories always stay above files in Explorer-style listings
  if (a.isDir !== b.isDir) {
    return a.isDir ? -1 : 1;
  }
  const factor = sortDir === 'asc' ? 1 : -1;
  const nameCmp = collator.compare(a.name, b.name);
  let cmp = 0;
  if (sortBy === 'size') {
    cmp = a.size - b.size;
  } else if (sortBy === 'mtime') {
    cmp = a.mtimeMs - b.mtimeMs;
  } else if (sortBy === 'type') {
    cmp =
      a.category.localeCompare(b.category) || a.ext.localeCompare(b.ext);
  } else {
    cmp = nameCmp;
  }
  return factor * cmp || nameCmp;
}

export function FileBrowserView({
  items,
  ctx,
  bridge,
  loading = false,
  error = null,
  emptyTitle = '没有符合条件的文件',
  emptyDescription,
  emptyActionSlot,
  navigation,
  headerSlot,
  filterSlot,
  toolbarTrailingSlot,
  toolbarInAddressBar = false,
  subHeaderSlot,
  viewMode: controlledView,
  onViewModeChange,
  availableViews = DEFAULT_VIEWS,
  sortBy: controlledSortBy,
  onSortByChange,
  sortDir: controlledSortDir,
  onSortDirChange,
  groupBy: controlledGroupBy,
  onGroupByChange,
  availableGroups = DEFAULT_GROUPS,
  disableInternalQueryFilter = false,
  query: controlledQuery,
  onQueryChange,
  searchPlaceholder = '搜索文件、文件夹…',
  showSearchInput = true,
  searchHost,
  searchTestId,
  searchScopeLabel,
  zoom: controlledZoom,
  onZoomChange,
  middleFileNames = true,
  marqueeEnabled = false,
  blankDoubleClickUp = false,
  selectedIds: controlledSelectedIds,
  onSelectionChange,
  clipboard,
  onItemClick,
  onItemDoubleClick,
  onOpenFolder,
  onOpenItem,
  onQuickLook,
  systemQuickLook = false,
  onItemContextMenu,
  onBackgroundContextMenu,
  onRenameItem,
  onBatchRename,
  onUndo,
  onOpenFolderInNewTab,
  renamingItemId: controlledRenamingId,
  onRenamingItemIdChange,
  onDeleteItems,
  onCopyItems,
  onCutItems,
  onPaste,
  onCreateFolder,
  onCopyPaths,
  onShowProperties,
  onNativeFileDrag,
  resolveCopyTarget,
  onItemDragStart,
  onDropPaths,
  renderItemMeta,
  onLoadMore,
  resetKey,
  showStatusBar = true,
  showToolbar = true,
  className,
  statusExtra,
}: FileBrowserViewProps) {
  const [showExtensions] = extensions.useValue();
  const [innerView, setInnerView] = useState<FileBrowserViewMode>(availableViews[0] ?? 'grid');
  const [innerSortBy, setInnerSortBy] = useState<FileBrowserSortField>('name');
  const [innerSortDir, setInnerSortDir] = useState<FileBrowserSortDir>('asc');
  const [innerGroupBy, setInnerGroupBy] = useState<FileBrowserGroupBy>(availableGroups[0] ?? 'none');
  const [innerQuery, setInnerQuery] = useState('');
  const [innerZoom, setInnerZoom] = useState(150);
  const [innerSelected, setInnerSelected] = useState<Set<string>>(() => new Set());
  const [innerRenamingId, setInnerRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState<string|null>(null);
  const [closedGroups, setClosedGroups] = useState<string[]>([]);
  const [limit, setLimit] = useState(180);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [bgDropActive, setBgDropActive] = useState(false);

  const addressBarRef = useRef<AddressBreadcrumbBarHandle | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const anchorIdRef = useRef<string | null>(null);
  const typeAheadRef = useRef<{ text: string; timer: number | null }>({ text: '', timer: null });

  const viewMode = controlledView ?? innerView;
  const sortBy = controlledSortBy ?? innerSortBy;
  const sortDir = controlledSortDir ?? innerSortDir;
  const groupBy = controlledGroupBy ?? innerGroupBy;
  const query = controlledQuery ?? innerQuery;
  const zoom = controlledZoom ?? innerZoom;
  const selectedIds = controlledSelectedIds ?? innerSelected;
  const renamingId = controlledRenamingId !== undefined ? controlledRenamingId : innerRenamingId;

  const setViewMode = (v: FileBrowserViewMode) => {
    if (controlledView === undefined) setInnerView(v);
    onViewModeChange?.(v);
  };
  const setSortBy = (f: FileBrowserSortField) => {
    if (controlledSortBy === undefined) setInnerSortBy(f);
    onSortByChange?.(f);
  };
  const setSortDir = (d: FileBrowserSortDir) => {
    if (controlledSortDir === undefined) setInnerSortDir(d);
    onSortDirChange?.(d);
  };
  const setGroupBy = (g: FileBrowserGroupBy) => {
    if (controlledGroupBy === undefined) setInnerGroupBy(g);
    onGroupByChange?.(g);
    setClosedGroups([]);
    setLimit(180);
  };
  const setQuery = (q: string) => {
    if (controlledQuery === undefined) setInnerQuery(q);
    onQueryChange?.(q);
  };
  const setZoom = (z: number) => {
    if (controlledZoom === undefined) setInnerZoom(z);
    onZoomChange?.(z);
  };
  const setRenamingId = useCallback(
    (id: string | null) => {
      if (controlledRenamingId === undefined) setInnerRenamingId(id);
      onRenamingItemIdChange?.(id);
    },
    [controlledRenamingId, onRenamingItemIdChange],
  );

  // Reset pagination & closed groups when resetKey changes
  const [previousKey,setPreviousKey]=useState(resetKey);
  if(previousKey!==resetKey){
    setPreviousKey(resetKey);
    setLimit(180);
    setClosedGroups([]);
  }
  useEffect(()=>{
    if(previousKey===resetKey)anchorIdRef.current=null;
  },[previousKey,resetKey]);

  const { expression, error: queryError } = useMemo(
    () => (disableInternalQueryFilter ? { expression: null, error: null } : tryParseQueryExpression(query)),
    [query, disableInternalQueryFilter],
  );

  const visibleItems = useMemo(() => {
    const filtered =
      disableInternalQueryFilter || !expression
        ? items
        : items.filter((item) =>
            matchQuery(expression, {
              filename: item.name,
              folder_path: item.folderDisplayPath ?? item.relPath ?? item.path,
              tags: item.tags ?? [],
              metadata_text: [
                item.ext,
                item.category,
                CATEGORY_LABELS[item.category],
                ...(item.tags ?? []),
              ].join(' '),
            }),
          );
    return [...filtered].sort((a, b) => compareItems(a, b, sortBy, sortDir));
  }, [items, disableInternalQueryFilter, expression, sortBy, sortDir]);

  const grouped = useMemo(() => {
    const map = new Map<string, FileBrowserItem[]>();
    if (groupBy === 'none' || groupBy === 'browse') {
      map.set('__all__', visibleItems);
      return map;
    }
    const buckets =
      groupBy === 'time'
        ? groupItemsByTime(visibleItems, (it) => it.mtimeMs)
        : groupBy === 'type'
          ? groupItemsByCategory(visibleItems, (it) => it.category)
          : groupBy === 'name'
            ? groupItemsByNameInitial(visibleItems, (it) => it.name)
            : null;
    if (buckets) {
      for (const b of buckets) {
        map.set(b.title, [...b.items]);
      }
      return map;
    }
    // folder grouping
    for (const it of visibleItems) {
      const key = it.folderDisplayPath || '根目录';
      const existing = map.get(key);
      if (existing) existing.push(it);
      else map.set(key, [it]);
    }
    return map;
  }, [visibleItems, groupBy]);

  const flatVisibleOrder = useMemo(() => {
    const out: FileBrowserItem[] = [];
    for (const [key, list] of grouped) {
      if (closedGroups.includes(key)) continue;
      for (const it of list) {
        out.push(it);
      }
    }
    return out;
  }, [grouped, closedGroups]);

  const cutPathSet = useMemo(() => {
    if (!clipboard || clipboard.mode !== 'cut') {
      return null;
    }
    return new Set(clipboard.paths.map((p) => defaultNormalizePath(p)));
  }, [clipboard]);

  const updateSelection = useCallback(
    (nextIds: Set<string>) => {
      if (controlledSelectedIds === undefined) {
        setInnerSelected(nextIds);
      }
      if (onSelectionChange) {
        const picked = items.filter((it) => nextIds.has(it.id));
        onSelectionChange(nextIds, picked);
      }
    },
    [controlledSelectedIds, items, onSelectionChange],
  );

  const selectedItems = useMemo(
    () => visibleItems.filter((it) => selectedIds.has(it.id)),
    [visibleItems, selectedIds],
  );

  const displayedSelection = useBrowserMarquee(scrollRef,{
    enabled:marqueeEnabled&&!loading&&!error&&!renamingId,
    // Changes to directory, tab or view geometry cancel an old drag.
    // Pagination is intentionally excluded: autoscroll may mount more items.
    scope:JSON.stringify([resetKey,viewMode,sortBy,sortDir,groupBy,query,closedGroups,zoom]),
    selection:selectedIds,
    commit:keys=>{
      const available=new Set(items.map(item=>item.id));
      const next=new Set(keys.filter(key=>available.has(key)));
      let anchor:string|null=null;
      for(const item of flatVisibleOrder)if(next.has(item.id))anchor=item.id;
      anchorIdRef.current=anchor;
      if(next.size!==selectedIds.size||[...next].some(key=>!selectedIds.has(key)))updateSelection(next);
    },
  });

  const [editingId,setEditingId]=useState(renamingId);
  if(editingId!==renamingId){
    setEditingId(renamingId);
    setRenameDraft(null);
  }
  // Focus & select stem when inline rename starts
  useEffect(() => {
    if (!renamingId) {
      return;
    }
    const target = items.find((it) => it.id === renamingId);
    if (!target) return;

    window.setTimeout(() => {
      const input = renameInputRef.current;
      if (!input) return;
      input.focus();
      const stem = selectExtension.value ? target.name : getFileStem(target.name, target.isDir);
      input.setSelectionRange(0, stem.length);
    }, 0);
  }, [renamingId, items]);

  const commitRename = async (item: FileBrowserItem) => {
    const trimmed = (renameDraft??item.name).trim();
    setRenamingId(null);
    if (!trimmed || trimmed === item.name || !onRenameItem) {
      return;
    }
    await onRenameItem(item, trimmed);
  };

  const scrollItemIntoView = useCallback((itemId: string) => {
    const container = scrollRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(itemId)}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, []);

  const getGridColumnCount = useCallback((): number => {
    if (viewMode === 'details' || viewMode === 'list') return 1;
    const container = scrollRef.current;
    if (!container) return 1;
    const cards = container.querySelectorAll<HTMLElement>('.fl-fb-card');
    if (cards.length < 2) return 1;
    const firstTop = cards[0]!.offsetTop;
    let cols = 1;
    for (let i = 1; i < cards.length; i++) {
      if (Math.abs(cards[i]!.offsetTop - firstTop) <= 4) cols++;
      else break;
    }
    return Math.max(1, cols);
  }, [viewMode]);

  const handleSortHeaderClick = (field: FileBrowserSortField) => {
    if (sortBy === field) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortDir(field === 'name' ? 'asc' : 'desc');
    }
  };

  const handleSelectItem = (item: FileBrowserItem, event: MouseEvent<HTMLElement>) => {
    const isCtrl = event.ctrlKey || event.metaKey;
    const isShift = event.shiftKey;

    if (isShift && anchorIdRef.current) {
      const anchorIdx = flatVisibleOrder.findIndex((it) => it.id === anchorIdRef.current);
      const targetIdx = flatVisibleOrder.findIndex((it) => it.id === item.id);
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const [start, end] = anchorIdx <= targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
        const next = new Set(isCtrl ? selectedIds : []);
        for (let i = start; i <= end; i += 1) {
          next.add(flatVisibleOrder[i]!.id);
        }
        updateSelection(next);
        onItemClick?.(item, event);
        return;
      }
    }

    if (isCtrl) {
      const next = new Set(selectedIds);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      anchorIdRef.current = item.id;
      updateSelection(next);
      onItemClick?.(item, event);
      return;
    }

    anchorIdRef.current = item.id;
    updateSelection(new Set([item.id]));
    onItemClick?.(item, event);
  };

  const handleActivateItem = (item: FileBrowserItem) => {
    if (onItemDoubleClick) {
      onItemDoubleClick(item);
      return;
    }
    if (item.isDir && onOpenFolder) {
      onOpenFolder(item);
    } else if (!item.isDir && onOpenItem) {
      onOpenItem(item);
    } else if (onQuickLook) {
      onQuickLook(item);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const isEditable =
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    // Shortcuts that work even from search bar / anywhere inside browser
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      addressBarRef.current?.focusInput();
      return;
    }
    if (event.altKey && event.key.toLowerCase() === 'd') {
      event.preventDefault();
      addressBarRef.current?.focusInput();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && showSearchInput) {
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      return;
    }
    if (shortcuts.refresh.matches(event) && navigation?.onRefresh) {
      event.preventDefault();
      navigation.onRefresh();
      return;
    }
    if (event.altKey && event.key === 'ArrowLeft' && navigation?.canGoBack) {
      event.preventDefault();
      navigation.onGoBack();
      return;
    }
    if (event.altKey && event.key === 'ArrowRight' && navigation?.canGoForward) {
      event.preventDefault();
      navigation.onGoForward();
      return;
    }
    if (event.altKey && event.key === 'ArrowUp' && navigation?.canGoUp) {
      event.preventDefault();
      navigation.onGoUp();
      return;
    }

    if (isEditable || target?.closest('.fl-command-menu')) {
      return;
    }

    // A focused browser is hosted by a dialog. Consume Escape only when
    // actually clearing a browser action; a subsequent Escape may close it.
    if (event.key === 'Escape') {
      if (renamingId) {
        event.preventDefault();
        setRenamingId(null);
        return;
      }
      if (query) {
        event.preventDefault();
        setQuery('');
        return;
      }
      if (selectedIds.size > 0) {
        event.preventDefault();
        updateSelection(new Set());
        return;
      }
      return;
    }

    if (event.key === 'Backspace' && navigation?.canGoUp) {
      event.preventDefault();
      navigation.onGoUp();
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      updateSelection(
        new Set(flatVisibleOrder.filter((it) => !selectedIds.has(it.id)).map((it) => it.id)),
      );
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      updateSelection(new Set(flatVisibleOrder.map((it) => it.id)));
      return;
    }

    if (shortcuts.create.matches(event)) {
      if (onCreateFolder) {
        event.preventDefault();
        onCreateFolder();
      }
      return;
    }

    if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c') {
      if (onCopyPaths) {
        event.preventDefault();
        onCopyPaths(selectedItems, false);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey && event.key.toLowerCase() === 'c') {
      if (onCopyPaths) {
        event.preventDefault();
        onCopyPaths(selectedItems, true);
      }
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'c' &&
      onCopyItems &&
      selectedItems.length > 0
    ) {
      event.preventDefault();
      onCopyItems(selectedItems);
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'x' &&
      onCutItems &&
      selectedItems.length > 0
    ) {
      event.preventDefault();
      onCutItems(selectedItems);
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'v' &&
      onPaste
    ) {
      event.preventDefault();
      onPaste();
      return;
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'z' &&
      onUndo
    ) {
      event.preventDefault();
      onUndo();
      return;
    }

    if (shortcuts.rename.matches(event)) {
      if (selectedItems.length === 1 && onRenameItem) {
        event.preventDefault();
        setRenamingId(selectedItems[0]!.id);
        return;
      }
      if (selectedItems.length > 1 && onBatchRename) {
        event.preventDefault();
        onBatchRename(selectedItems);
        return;
      }
    }

    if (event.key === 'Delete' && onDeleteItems && selectedItems.length > 0) {
      event.preventDefault();
      onDeleteItems(selectedItems, event.shiftKey);
      return;
    }

    if (shortcuts.preview.matches(event) && onQuickLook) {
      if(systemQuickLook){
        const pane=scrollRef.current;
        const control=target?.closest('button, a, [role=button], thead, .fl-fb-group-heading, .fl-fb-load-more');
        // Toolbar buttons, search, inline editors and group controls retain
        // their own Space activation; only the actual file area owns Preview.
        if(!target||!pane?.contains(target)||(control&&!control.matches('.fl-fb-card,.fl-fb-row')))return;
        if(!selectedIds.size)return;
        event.preventDefault();
        event.stopPropagation();
        if(!event.repeat&&selectedIds.size===1&&selectedItems.length===1&&!selectedItems[0]!.isDir)
          onQuickLook(selectedItems[0]!);
        return;
      }
      // The reusable archive/library view has its own explicit internal
      // preview/navigation callback, independent of the system service.
      if(selectedItems.length>0&&!event.repeat){
        event.preventDefault();
        onQuickLook(selectedItems[0]!);
        return;
      }
    }

    if (event.altKey && event.key === 'Enter' && onShowProperties) {
      event.preventDefault();
      onShowProperties(selectedItems);
      return;
    }

    if (event.key === 'Enter' && !event.altKey && selectedItems.length > 0) {
      event.preventDefault();
      handleActivateItem(selectedItems[0]!);
      return;
    }

    // Home / End and Arrow key navigation (row-aware in grid views)
    if (
      (event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowLeft' ||
        event.key === 'Home' ||
        event.key === 'End') &&
      flatVisibleOrder.length > 0
    ) {
      event.preventDefault();
      const currentIdx = flatVisibleOrder.findIndex((it) => selectedIds.has(it.id));
      let nextIdx: number;
      if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = flatVisibleOrder.length - 1;
      } else {
        const cols = event.key === 'ArrowDown' || event.key === 'ArrowUp' ? getGridColumnCount() : 1;
        const delta = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? cols : -cols;
        nextIdx =
          currentIdx < 0
            ? 0
            : Math.max(0, Math.min(flatVisibleOrder.length - 1, currentIdx + delta));
      }
      const nextItem = flatVisibleOrder[nextIdx];
      if (!nextItem) return;
      if (event.shiftKey && anchorIdRef.current) {
        const anchorIdx = flatVisibleOrder.findIndex((it) => it.id === anchorIdRef.current);
        const [start, end] = anchorIdx <= nextIdx ? [anchorIdx, nextIdx] : [nextIdx, anchorIdx];
        const next = new Set<string>();
        for (let i = Math.max(0, start); i <= end; i += 1) {
          next.add(flatVisibleOrder[i]!.id);
        }
        updateSelection(next);
      } else {
        anchorIdRef.current = nextItem.id;
        updateSelection(new Set([nextItem.id]));
      }
      scrollItemIntoView(nextItem.id);
      return;
    }

    // Type-ahead jump by filename prefix
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      flatVisibleOrder.length > 0
    ) {
      const store = typeAheadRef.current;
      if (store.timer !== null) {
        window.clearTimeout(store.timer);
      }
      store.text += event.key.toLowerCase();
      store.timer = window.setTimeout(() => {
        store.text = '';
        store.timer = null;
      }, 650);
      const match = flatVisibleOrder.find((it) =>
        it.name.toLowerCase().startsWith(store.text),
      );
      if (match) {
        anchorIdRef.current = match.id;
        updateSelection(new Set([match.id]));
        scrollItemIntoView(match.id);
      }
    }
  };

  const handleMouseUp = (event: MouseEvent<HTMLDivElement>) => {
    // Mouse button 3 = Back, button 4 = Forward
    if (event.button === 3 && navigation?.canGoBack) {
      event.preventDefault();
      navigation.onGoBack();
    } else if (event.button === 4 && navigation?.canGoForward) {
      event.preventDefault();
      navigation.onGoForward();
    }
  };

  const nativeStart = canDragToWindows(bridge) && ctx
    ? onNativeFileDrag ?? ((entries: FileBrowserItem[]) => dragPaths(ctx, entries.map(it => it.path)))
    : undefined;
  const startPointerDrag = useBrowserDrag(scrollRef, resetKey, onDropPaths, nativeStart,
    ctx && onDropPaths ? (target, paths) => ctx.emit('archive:collect', archiveCollection(target, paths)) : undefined, resolveCopyTarget);
  const dragProps = (item: FileBrowserItem) => ({
    'data-drop-dir': item.isDir ? item.path : undefined,
    draggable: !nativeStart && renamingId !== item.id,
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (renamingId === item.id) return;
      startPointerDrag(event, () => selectedIds.has(item.id) ? selectedItems : [item]);
    },
    onDragStart: (event: DragEvent<HTMLElement>) => {
      if (nativeStart || renamingId === item.id) event.preventDefault();
      else handleDragStartInternal(item, event);
    },
  });

  const handleDragStartInternal = (item: FileBrowserItem, event: DragEvent<HTMLElement>) => {
    const dragging = selectedIds.has(item.id) ? selectedItems : [item];
    if (onItemDragStart) {
      onItemDragStart(item, dragging, event);
      return;
    }
    if (onDropPaths) {
      event.dataTransfer.effectAllowed = 'copyMove';
      event.dataTransfer.setData(
        FILE_BROWSER_DRAG_MIME,
        JSON.stringify(dragging.map((it) => it.path)),
      );
    }
  };

  const parseDroppedPaths = (event: DragEvent<HTMLElement>): string[] | null => {
    const raw = event.dataTransfer.getData(FILE_BROWSER_DRAG_MIME);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed) && parsed.every((v) => typeof v === 'string')) {
        return parsed;
      }
    } catch {
      return null;
    }
    return null;
  };

  const renderBadge = (item: FileBrowserItem) => {
    if (!item.badge) return null;
    const toneClass = item.badgeTone ? `is-${item.badgeTone}` : '';
    return <span className={`fl-fb-badge ${toneClass}`} title={item.badge}>{item.badge}</span>;
  };

  const renderRenameOrTitle = (item: FileBrowserItem, titleClassName: string) => {
    if (renamingId === item.id) {
      return (
        <input
          ref={renameInputRef}
          type="text"
          className="fl-fb-rename-input"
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
            } else if (e.key === 'Tab') {
              e.preventDefault();
              const idx = flatVisibleOrder.findIndex((it) => it.id === item.id);
              const nextIdx = idx + (e.shiftKey ? -1 : 1);
              const nextItem = flatVisibleOrder[nextIdx];
              void commitRename(item).then(() => {
                if (nextItem) {
                  anchorIdRef.current = nextItem.id;
                  updateSelection(new Set([nextItem.id]));
                  setRenamingId(nextItem.id);
                  scrollItemIntoView(nextItem.id);
                }
              });
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setRenamingId(null);
            }
          }}
        />
      );
    }
    const name=showExtensions ? item.name : getFileStem(item.name, item.isDir);
    return middleFileNames ? <MiddleEllipsis text={name} className={titleClassName} title={item.name} aria-label={item.name}/>
      : <span className={titleClassName} title={item.name}>{name}</span>;
  };

  // Status bar aggregates
  const folderCount = visibleItems.filter((it) => it.isDir).length;
  const fileCount = visibleItems.length - folderCount;
  const totalBytes = useMemo(
    () => visibleItems.reduce((acc, it) => acc + (it.isDir ? 0 : it.size), 0),
    [visibleItems],
  );
  const selectedBytes = useMemo(
    () => selectedItems.reduce((acc, it) => acc + (it.isDir ? 0 : it.size), 0),
    [selectedItems],
  );

  const isGrouped = groupBy !== 'none' && groupBy !== 'browse';
  let remaining = limit;
  const inlineToolbar = toolbarInAddressBar && Boolean(navigation);
  const searchField = showToolbar && showSearchInput ? (
    <FileBrowserSearchField inputRef={searchInputRef} query={query} onChange={setQuery}
      placeholder={searchPlaceholder} inTitleBar={Boolean(searchHost)}
      testId={searchHost ? searchTestId : undefined} scopeLabel={searchScopeLabel} />
  ) : null;
  const toolbarControls = showToolbar ? (
        <div className={inlineToolbar ? "fl-fb-toolbar fl-fb-toolbar--inline" : "fl-fb-toolbar"}>
          {!searchHost && !inlineToolbar && searchField}

          <CommandMenu
            popover
            name={`排序，${SORT_LABELS[sortBy]}${sortDir === 'asc' ? '升序' : '降序'}`}
            label={
              <>
                {!inlineToolbar && SORT_LABELS[sortBy]}
                {sortDir === 'asc' ? <ArrowUpIcon size={13} /> : <ArrowDownIcon size={13} />}
              </>
            }
          >
            <div className="fl-fb-arrange">
              <span>排序</span>
              <select
                aria-label="排序"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as FileBrowserSortField)}
              >
                {(['name', 'mtime', 'type', 'size'] as const).map((field) => (
                  <option key={field} value={field}>
                    {SORT_LABELS[field]}
                  </option>
                ))}
              </select>

              <button
                type="button"
                aria-label={sortDir === 'asc' ? '升序' : '降序'}
                title={sortDir === 'asc' ? '当前升序，点击切换降序' : '当前降序，点击切换升序'}
                onClick={() => setSortDir(sortDir === 'asc' ? 'desc' : 'asc')}
              >
                {sortDir === 'asc' ? <ArrowUpIcon size={14} /> : <ArrowDownIcon size={14} />}
              </button>
              <div className="fl-fb-arrange-actions" role="group" aria-label="选择操作">
                <button
                  type="button"
                  title="反选当前可见项 (Ctrl+Shift+A)"
                  onClick={() =>
                    updateSelection(
                      new Set(flatVisibleOrder.filter((it) => !selectedIds.has(it.id)).map((it) => it.id)),
                    )
                  }
                >
                  <CheckIcon size={14} aria-hidden="true" /> 反选
                </button>
                <button
                  type="button"
                  disabled={!(selectedItems.length === 1 && !selectedItems[0]!.isDir)}
                  title="选中同扩展名的所有文件"
                  onClick={() => {
                    const ext = selectedItems[0]?.ext;
                    if (ext === undefined) return;
                    updateSelection(
                      new Set(flatVisibleOrder.filter((it) => !it.isDir && it.ext === ext).map((it) => it.id)),
                    );
                  }}
                >
                  <LayersIcon size={14} aria-hidden="true" /> 选同扩展名
                </button>
              </div>
            </div>
          </CommandMenu>

          {availableGroups.length > 1 && (
            <CommandMenu
              popover
              name={`分组，${GROUP_LABELS[groupBy]}`}
              label={
                <>
                  <LayoutDashboardIcon size={15} />
                  {!inlineToolbar && GROUP_LABELS[groupBy]}
                </>
              }
            >
              <div className="fl-fb-arrange fl-fb-group-options">
                <span>分组</span>
                <select
                  aria-label="分组"
                  value={groupBy}
                  onChange={(e) => setGroupBy(e.target.value as FileBrowserGroupBy)}
                >
                  {availableGroups.map((g) => (
                    <option key={g} value={g}>
                      {GROUP_LABELS[g]}
                    </option>
                  ))}
                </select>
                {isGrouped && (
                  <button type="button" onClick={() => setClosedGroups(closedGroups.length ? [] : [...grouped.keys()])}>
                    {closedGroups.length ? <ChevronDownIcon size={14} aria-hidden="true" /> : <ChevronRightIcon size={14} aria-hidden="true" />} {closedGroups.length ? '展开' : '折叠'}全部
                  </button>
                )}
              </div>
            </CommandMenu>
          )}

          {availableViews.length > 1 || (viewMode !== 'details' && viewMode !== 'list') ? (
            <CommandMenu popover name={`视图模式，${VIEW_LABELS[viewMode]}`} label={<><ViewModeGlyph mode={viewMode} />{!inlineToolbar && VIEW_LABELS[viewMode]}</>}>
              {availableViews.length > 1 && (
                <div className="fl-fb-view-group" role="group" aria-label="视图模式">
                  {availableViews.map((v) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={v === viewMode}
                      onClick={() => setViewMode(v)}
                    >
                      <ViewModeGlyph mode={v} /> {VIEW_LABELS[v]}
                      {v === viewMode && <CheckIcon size={14} aria-hidden="true" className="fl-fb-view-check" />}
                    </button>
                  ))}
                </div>
              )}
              {viewMode !== 'details' && viewMode !== 'list' && (
                <div className="fl-fb-zoom-row">
                  <span>缩略图</span>
                  <input
                    aria-label="文件大小缩放"
                    className="fl-fb-zoom"
                    type="range"
                    min="90"
                    max="320"
                    value={zoom}
                    onChange={(e) => setZoom(Number(e.target.value))}
                  />
                  <span>{zoom}</span>
                </div>
              )}
            </CommandMenu>
          ) : null}

          {toolbarTrailingSlot}
        </div>
      ) : null;


  return (
    <div
      className={className ? `fl-fb-root ${className}` : 'fl-fb-root'}
      onKeyDown={handleKeyDown}
      onMouseUp={handleMouseUp}
    >
      {headerSlot}

      {navigation ? <AddressBreadcrumbBar ref={addressBarRef} {...navigation}
        trailingSlot={inlineToolbar ? <>{navigation.trailingSlot}{toolbarControls}</> : navigation.trailingSlot}
      /> : null}

      {searchHost ? createPortal(searchField, searchHost) : inlineToolbar && searchField}
      {!inlineToolbar && toolbarControls}

      {filterSlot ? <div className="fl-fb-filterbar">{filterSlot}</div> : null}

      {queryError ? <small className="fl-fb-query-error">{queryError.message}</small> : null}

      {subHeaderSlot}

      <div
        ref={scrollRef}
        tabIndex={0}
        data-drop-dir={onDropPaths && navigation?.currentPath ? navigation.currentPath : undefined}
        className={bgDropActive ? 'fl-fb-scroll is-drop-target' : 'fl-fb-scroll'}
        onWheel={(e) => {
          if ((e.ctrlKey || e.metaKey) && viewMode !== 'details' && viewMode !== 'list') {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 16 : -16;
            setZoom(Math.max(90, Math.min(320, zoom + delta)));
          }
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollTop + el.clientHeight > el.scrollHeight - 400) {
            setLimit((n) => n + 180);
            onLoadMore?.();
          }
        }}
        onClick={(e) => {
          const isBlank = isBrowserBackground(e.target);
          if (isBlank && selectedIds.size > 0) {
            updateSelection(new Set());
          }
        }}
        onDoubleClick={(e)=>{
          if(!blankDoubleClickUp||!navigation?.canGoUp||e.button!==0||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||
            !isBrowserBackground(e.target)||marqueeScrollbarHit(e.currentTarget,e.clientX,e.clientY))return;
          e.preventDefault();
          e.stopPropagation();
          navigation.onGoUp();
        }}
        onContextMenu={(e) => {
          if (!onBackgroundContextMenu) return;
          const isBlank = isBrowserBackground(e.target);
          if (isBlank) {
            e.preventDefault();
            onBackgroundContextMenu(e);
          }
        }}
        onDragOver={(e) => {
          if (!onDropPaths) return;
          if (Array.from(e.dataTransfer.types).includes(FILE_BROWSER_DRAG_MIME)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move';
            setBgDropActive(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.target === e.currentTarget) {
            setBgDropActive(false);
          }
        }}
        onDrop={(e) => {
          setBgDropActive(false);
          setDropTargetId(null);
          if (!onDropPaths) return;
          const paths = parseDroppedPaths(e);
          if (paths && paths.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            onDropPaths(paths, null, e.ctrlKey ? 'copy' : 'move');
          }
        }}
      >
        {loading ? (
          <div className="fl-fb-state">
            <p>正在加载…</p>
          </div>
        ) : error ? (
          <div className="fl-fb-state is-error">
            <h4>读取失败</h4>
            <p>{error}</p>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="fl-fb-state">
            <h4>{emptyTitle}</h4>
            {emptyDescription ? <p>{emptyDescription}</p> : null}
            {emptyActionSlot}
          </div>
        ) : (
          [...grouped].map(([groupKey, list]) => {
            if (list.length === 0 || remaining <= 0) return null;
            const folded = isGrouped && closedGroups.includes(groupKey);
            const slice = folded ? [] : list.slice(0, remaining);
            remaining -= slice.length;
            const groupBytes = list.reduce((acc, it) => acc + (it.isDir ? 0 : it.size), 0);

            return (
              <section key={groupKey}>
                {isGrouped ? (
                  <div className="fl-fb-group-title-row">
                    <button
                      type="button"
                      className="fl-fb-group-heading"
                      aria-expanded={!folded}
                      onClick={() =>
                        setClosedGroups(
                          folded
                            ? closedGroups.filter((k) => k !== groupKey)
                            : [...closedGroups, groupKey],
                        )
                      }
                    >
                      {folded ? <ChevronRightIcon size={14} /> : <ChevronDownIcon size={14} />} {groupKey} · {list.length}{groupBytes > 0 ? ` · ${formatFileSize(groupBytes)}` : ''}
                    </button>
                  </div>
                ) : null}

                {!folded && viewMode === 'details' ? (
                  <table className="fl-fb-details-table">
                    <thead>
                      <tr>
                        <th className="fl-fb-col-name">
                          <button
                            type="button"
                            className="fl-fb-col-sort-btn"
                            onClick={() => handleSortHeaderClick('name')}
                          >
                            名称 {sortBy === 'name' ? (sortDir === 'asc' ? <ArrowUpIcon size={14} /> : <ArrowDownIcon size={14} />) : ''}
                          </button>
                        </th>
                        <th className="fl-fb-col-date">
                          <button
                            type="button"
                            className="fl-fb-col-sort-btn"
                            onClick={() => handleSortHeaderClick('mtime')}
                          >
                            修改日期 {sortBy === 'mtime' ? (sortDir === 'asc' ? <ArrowUpIcon size={14} /> : <ArrowDownIcon size={14} />) : ''}
                          </button>
                        </th>
                        <th className="fl-fb-col-type">
                          <button
                            type="button"
                            className="fl-fb-col-sort-btn"
                            onClick={() => handleSortHeaderClick('type')}
                          >
                            类型 {sortBy === 'type' ? (sortDir === 'asc' ? <ArrowUpIcon size={14} /> : <ArrowDownIcon size={14} />) : ''}
                          </button>
                        </th>
                        <th className="fl-fb-col-size">
                          <button
                            type="button"
                            className="fl-fb-col-sort-btn"
                            onClick={() => handleSortHeaderClick('size')}
                          >
                            大小 {sortBy === 'size' ? (sortDir === 'asc' ? <ArrowUpIcon size={14} /> : <ArrowDownIcon size={14} />) : ''}
                          </button>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {slice.map((item) => {
                        const selected = displayedSelection.has(item.id);
                        const isCut = Boolean(cutPathSet?.has(defaultNormalizePath(item.path)));
                        const isDrop = dropTargetId === item.id;
                        const dateLabel=formatFileDate(item.mtimeMs);
                        const typeLabel=item.isDir?'文件夹':item.ext?item.ext.toUpperCase():CATEGORY_LABELS[item.category];
                        const sizeLabel=item.isDir?(item.itemCount!==undefined?`${item.itemCount} 项`:'—'):formatFileSize(item.size);
                        return (
                          <tr
                            key={item.id}
                            className={[
                              'fl-fb-row',
                              selected ? 'is-selected' : '',
                              isCut ? 'is-cut' : '',
                              isDrop ? 'is-drop-target' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            aria-selected={selected}
                            data-item-id={item.id}
                            data-marquee-key={marqueeEnabled?item.id:undefined}
                            title={item.path}
                            {...dragProps(item)}
                            onAuxClick={(e) => {
                              if (e.button === 1 && item.isDir && onOpenFolderInNewTab) {
                                e.preventDefault();
                                e.stopPropagation();
                                onOpenFolderInNewTab(item.path);
                              }
                            }}
                            onDragOver={(e) => {
                              if (!item.isDir || !onDropPaths) return;
                              if (Array.from(e.dataTransfer.types).includes(FILE_BROWSER_DRAG_MIME)) {
                                e.preventDefault();
                                e.stopPropagation();
                                setDropTargetId(item.id);
                              }
                            }}
                            onDragLeave={() => {
                              if (dropTargetId === item.id) setDropTargetId(null);
                            }}
                            onDrop={(e) => {
                              if (!item.isDir || !onDropPaths) return;
                              const paths = parseDroppedPaths(e);
                              setDropTargetId(null);
                              setBgDropActive(false);
                              if (paths && paths.length > 0) {
                                e.preventDefault();
                                e.stopPropagation();
                                onDropPaths(paths, item.path, e.ctrlKey ? 'copy' : 'move');
                              }
                            }}
                            onClick={(e) => handleSelectItem(item, e)}
                            onDoubleClick={() => handleActivateItem(item)}
                            onContextMenu={(e) => {
                              if (!onItemContextMenu) return;
                              e.preventDefault();
                              e.stopPropagation();
                              if (!selectedIds.has(item.id)) {
                                anchorIdRef.current = item.id;
                                updateSelection(new Set([item.id]));
                              }
                              onItemContextMenu(item, e);
                            }}
                          >
                            <td>
                              <div className="fl-fb-row-name-cell">
                                <FileBrowserThumb
                                  ctx={ctx}
                                  bridge={bridge}
                                  item={item}
                                  className="fl-fb-row-thumb"
                                  compact
                                />
                                {renderRenameOrTitle(item, 'fl-fb-row-name')}
                                {renderBadge(item)}
                              </div>
                            </td>
                            <td title={dateLabel} aria-label={dateLabel}>
                              {dateLabel.slice(0, 10)}
                              <span className="fl-fb-time">{dateLabel.slice(10)}</span>
                            </td>
                            <td title={typeLabel}>{typeLabel}</td>
                            <td title={sizeLabel}>{sizeLabel}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : !folded ? (
                  <div
                    className="fl-fb-grid"
                    data-view={viewMode}
                    style={{ '--tile': `${zoom}px` } as CSSProperties}
                  >
                    {slice.map((item) => {
                      const selected = displayedSelection.has(item.id);
                      const isCut = Boolean(cutPathSet?.has(defaultNormalizePath(item.path)));
                      const isDrop = dropTargetId === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={[
                            'fl-fb-card',
                            selected ? 'is-selected' : '',
                            isCut ? 'is-cut' : '',
                            isDrop ? 'is-drop-target' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          aria-pressed={selected}
                          data-item-id={item.id}
                          data-marquee-key={marqueeEnabled?item.id:undefined}
                          title={item.relPath || item.path}
                          {...dragProps(item)}
                          onAuxClick={(e) => {
                            if (e.button === 1 && item.isDir && onOpenFolderInNewTab) {
                              e.preventDefault();
                              e.stopPropagation();
                              onOpenFolderInNewTab(item.path);
                            }
                          }}
                          onDragOver={(e) => {
                            if (!item.isDir || !onDropPaths) return;
                            if (Array.from(e.dataTransfer.types).includes(FILE_BROWSER_DRAG_MIME)) {
                              e.preventDefault();
                              e.stopPropagation();
                              setDropTargetId(item.id);
                            }
                          }}
                          onDragLeave={() => {
                            if (dropTargetId === item.id) setDropTargetId(null);
                          }}
                          onDrop={(e) => {
                            if (!item.isDir || !onDropPaths) return;
                            const paths = parseDroppedPaths(e);
                            setDropTargetId(null);
                            setBgDropActive(false);
                            if (paths && paths.length > 0) {
                              e.preventDefault();
                              e.stopPropagation();
                              onDropPaths(paths, item.path, e.ctrlKey ? 'copy' : 'move');
                            }
                          }}
                          onClick={(e) => handleSelectItem(item, e)}
                          onDoubleClick={() => handleActivateItem(item)}
                          onContextMenu={(e) => {
                            if (!onItemContextMenu) return;
                            e.preventDefault();
                            e.stopPropagation();
                            if (!selectedIds.has(item.id)) {
                              anchorIdRef.current = item.id;
                              updateSelection(new Set([item.id]));
                            }
                            onItemContextMenu(item, e);
                          }}
                        >
                          <FileBrowserThumb
                            ctx={ctx}
                            bridge={bridge}
                            item={item}
                            compact={viewMode === 'list'}
                          />
                          {renderRenameOrTitle(item, 'fl-fb-card-title')}
                          {renderItemMeta ? renderItemMeta(item) : renderBadge(item) ? (
                            <span className="fl-fb-card-sub">{renderBadge(item)}</span>
                          ) : null}
                          <span className="fl-fb-card-sub">
                            {item.isDir
                              ? item.itemCount !== undefined
                                ? `${item.itemCount} 项`
                                : '文件夹'
                              : `${formatFileSize(item.size)}${item.mtimeMs ? ` · ${formatFileShortDate(item.mtimeMs)}` : ''}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            );
          })
        )}

        {remaining <= 0 && visibleItems.length > limit ? (
          <button
            type="button"
            className="fl-fb-load-more"
            onClick={() => setLimit((n) => n + 180)}
          >
            <MoreHorizontalIcon size={14} aria-hidden="true" /> 加载更多
          </button>
        ) : null}
      </div>

      {showStatusBar ? (
        <div className="fl-fb-statusbar" data-testid="fb-statusbar">
          <div className="fl-fb-status-group">
            <span>
              {visibleItems.length} 项
              {folderCount > 0 || fileCount > 0 ? `（${folderCount} 文件夹，${fileCount} 文件）` : ''}
            </span>
            {totalBytes > 0 ? <span>{formatFileSize(totalBytes)}</span> : null}
            {selectedItems.length > 0 ? (
              <span>
                已选 {selectedItems.length} 项
                {selectedBytes > 0 ? `（${formatFileSize(selectedBytes)}）` : ''}
              </span>
            ) : null}
          </div>
          <div className="fl-fb-status-group">
            {clipboard && clipboard.paths.length > 0 ? (
              <span>
                {clipboard.mode === 'cut' ? '已剪切' : '已复制'} {clipboard.paths.length} 项
              </span>
            ) : null}
            {nativeStart && <span title="原文件保留在原位置，按 Esc 取消">
              {onDropPaths ? '拖到窗口外或按 Alt 拖出' : '拖到其他程序'}
            </span>}
            {statusExtra}
          </div>
        </div>
      ) : null}
    </div>
  );
}
