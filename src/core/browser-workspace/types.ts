import type {
  FileBrowserGroupBy,
  FileBrowserSortDir,
  FileBrowserSortField,
  FileBrowserViewMode,
  NavigationHistoryState,
} from '../file-browser';

export type BrowserLayoutMode = 'single' | 'dual' | 'columns';
export type PaneId = 'left' | 'right';

export interface BrowserTabState {
  id: string;
  path: string;
  history: NavigationHistoryState;
  viewMode: FileBrowserViewMode;
  sortBy: FileBrowserSortField;
  sortDir: FileBrowserSortDir;
  groupBy: FileBrowserGroupBy;
  zoom: number;
  query: string;
}

export interface BrowserPaneState {
  tabs: BrowserTabState[];
  activeTabId: string;
}

export interface FavoriteGroup {
  id: string;
  name: string;
  collapsed?: boolean;
}

export interface FavoriteFolder {
  path: string;
  label: string;
  groupId?: string | null;
}

export const sidebarSections = ['quick', 'favorites', 'drives', 'projects', 'recents'] as const;
export type SidebarSection = (typeof sidebarSections)[number];

export interface BrowserWorkspaceState {
  layoutMode: BrowserLayoutMode;
  splitRatio: number;
  activePane: PaneId;
  panes: {
    left: BrowserPaneState;
    right: BrowserPaneState;
  };
  favorites: FavoriteFolder[];
  favoriteGroups: FavoriteGroup[];
  recents: string[];
  showHidden: boolean;
  sidebarOpen: boolean;
  collapsedSections: SidebarSection[];
  previewOpen: boolean;
}
