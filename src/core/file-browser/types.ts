import type { DragEvent, MouseEvent, ReactNode } from 'react';
import type { Context } from 'cordis';
import type { BridgeService } from '../services/bridge.service';
import type { MediaCategory } from './logic/media-formats';

export type FileBrowserViewMode = 'details' | 'list' | 'grid' | 'masonry' | 'justified';
export type FileBrowserSortField = 'name' | 'mtime' | 'type' | 'size';
export type FileBrowserSortDir = 'asc' | 'desc';
export type FileBrowserGroupBy = 'browse' | 'folder' | 'time' | 'type' | 'name' | 'none';

export interface BreadcrumbSegment {
  readonly label: string;
  readonly path: string;
}

export interface FileBrowserItem {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly relPath?: string;
  readonly isDir: boolean;
  readonly size: number;
  readonly mtimeMs: number;
  /** Optional content revision shared by plugin previews of the same file. */
  readonly previewRevision?: string | number;
  readonly ext: string;
  readonly category: MediaCategory | 'folder';
  readonly itemCount?: number;
  readonly tags?: readonly string[];
  readonly badge?: string;
  readonly badgeTone?: 'accent' | 'warn' | 'muted' | 'danger';
  readonly offline?: boolean;
  readonly hidden?: boolean;
  readonly thumbPath?: string;
  readonly cachedThumbUrls?: readonly string[];
  readonly blob?: File;
  readonly folderDisplayPath?: string;
  readonly raw?: unknown;
}

export interface FileBrowserNavigationProps {
  currentPath: string;
  breadcrumbs: readonly BreadcrumbSegment[];
  canGoBack: boolean;
  canGoForward: boolean;
  canGoUp: boolean;
  historyEntries?: readonly string[];
  historyIndex?: number;
  editable?: boolean;
  placeholder?: string;
  onGoBack: () => void;
  onGoForward: () => void;
  onGoUp: () => void;
  onRefresh?: () => void;
  onNavigate: (path: string) => void;
  onSelectHistoryIndex?: (index: number) => void;
  completePath?: (path:string) => Promise<string[]>;
  onListSubfolders?: (path: string) => Promise<BreadcrumbSegment[]>;
  onCopyPath?: (path: string) => void;
  trailingSlot?: ReactNode;
}

export interface FileBrowserClipboardState {
  readonly mode: 'copy' | 'cut';
  readonly paths: readonly string[];
}

export interface FileBrowserViewProps {
  items: readonly FileBrowserItem[];
  ctx?: Context;
  bridge?: BridgeService;
  loading?: boolean;
  error?: string | null;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyActionSlot?: ReactNode;

  // Navigation bar
  navigation?: FileBrowserNavigationProps;

  // Slots
  headerSlot?: ReactNode;
  filterSlot?: ReactNode;
  toolbarTrailingSlot?: ReactNode;
  /** Put compact pane controls directly after the navigation copy action. */
  toolbarInAddressBar?: boolean;
  subHeaderSlot?: ReactNode;

  // Controlled / uncontrolled view options
  viewMode?: FileBrowserViewMode;
  onViewModeChange?: (mode: FileBrowserViewMode) => void;
  availableViews?: readonly FileBrowserViewMode[];

  sortBy?: FileBrowserSortField;
  onSortByChange?: (field: FileBrowserSortField) => void;
  sortDir?: FileBrowserSortDir;
  onSortDirChange?: (dir: FileBrowserSortDir) => void;

  groupBy?: FileBrowserGroupBy;
  onGroupByChange?: (group: FileBrowserGroupBy) => void;
  availableGroups?: readonly FileBrowserGroupBy[];
  /** Disable internal filtering/grouping (caller already filtered items). */
  disableInternalQueryFilter?: boolean;

  query?: string;
  onQueryChange?: (query: string) => void;
  searchPlaceholder?: string;
  showSearchInput?: boolean;
  /** Mount the same controlled search in the window title bar while active. */
  searchHost?: HTMLElement | null;
  searchTestId?: string;
  searchScopeLabel?: string;

  zoom?: number;
  onZoomChange?: (zoom: number) => void;

  /** Project-index callers may keep their own application title presentation. */
  middleFileNames?: boolean;

  // Selection
  /** Enable blank-space rectangular selection in this file view. */
  marqueeEnabled?: boolean;
  /** Only browse workspaces use blank-space double-click as parent navigation. */
  blankDoubleClickUp?: boolean;
  selectedIds?: ReadonlySet<string>;
  onSelectionChange?: (ids: Set<string>, items: FileBrowserItem[]) => void;

  // Clipboard visual highlight (cut dimming & status bar readout)
  clipboard?: FileBrowserClipboardState | null;

  // Item interactions
  onItemClick?: (item: FileBrowserItem, event: MouseEvent<HTMLElement>) => void;
  onItemDoubleClick?: (item: FileBrowserItem) => void;
  onOpenFolder?: (item: FileBrowserItem) => void;
  onOpenItem?: (item: FileBrowserItem) => void;
  onQuickLook?: (item: FileBrowserItem) => void;
  /** Keyboard preview uses the system QuickLook command on one actual file. */
  systemQuickLook?: boolean;
  onItemContextMenu?: (item: FileBrowserItem, event: MouseEvent<HTMLElement>) => void;
  onBackgroundContextMenu?: (event: MouseEvent<HTMLElement>) => void;

  // File operations
  onRenameItem?: (item: FileBrowserItem, newName: string) => void | Promise<void>;
  onBatchRename?: (items: FileBrowserItem[]) => void;
  onUndo?: () => void;
  onOpenFolderInNewTab?: (path: string) => void;
  renamingItemId?: string | null;
  onRenamingItemIdChange?: (id: string | null) => void;
  onDeleteItems?: (items: FileBrowserItem[], permanent: boolean) => void;
  onCopyItems?: (items: FileBrowserItem[]) => void;
  onCutItems?: (items: FileBrowserItem[]) => void;
  onPaste?: () => void;
  onCreateFolder?: () => void;
  onCopyPaths?: (items: FileBrowserItem[], quoted: boolean) => void;
  onShowProperties?: (items: FileBrowserItem[]) => void;

  // Drag & Drop
  onNativeFileDrag?: (items: FileBrowserItem[]) => void;
  /** Copy-only sources can define destinations without exposing move or cut. */
  resolveCopyTarget?: (element: Element, items: FileBrowserItem[]) =>
    { element: HTMLElement; label: string; copy: (point?: {x:number; y:number}) => void } | undefined;
  onItemDragStart?: (
    item: FileBrowserItem,
    selectedItems: FileBrowserItem[],
    event: DragEvent<HTMLElement>,
  ) => void;
  onDropPaths?: (sourcePaths: string[], targetDir: string | null, mode: 'copy' | 'move') => void;
  /** Render extra small inline metadata below card title (e.g., tags/archive state). */
  renderItemMeta?: (item: FileBrowserItem) => ReactNode;

  // Scroll & layout
  onLoadMore?: () => void;
  resetKey?: string;
  showStatusBar?: boolean;
  showToolbar?: boolean;
  className?: string;
  statusExtra?: ReactNode;
}

export const FILE_BROWSER_DRAG_MIME = 'application/x-filelane-paths';
