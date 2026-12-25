export type PhotoWallLayoutMode = 'grid' | 'masonry';

export interface SearchModalState {
  open: boolean;
  query: string;
  matched: number;
  totalIndexed: number;
  elapsedMs: number;
  loading: boolean;
  error: string | null;
}

export interface ScanProgressState {
  taskId: string | null;
  rootPath: string | null;
  isScanning: boolean;
  totalIndexed: number;
}

export interface LayoutOptions {
  columns?: number;
  gap?: number;
  cellWidth?: number;
  cellHeight?: number;
}

export interface PhotoWallController {
  getLayoutMode: () => PhotoWallLayoutMode;
  setLayoutMode: (mode: PhotoWallLayoutMode) => void;
  applyLayout: (mode: PhotoWallLayoutMode) => void;
  isSearchOpen: () => boolean;
  setSearchOpen: (open: boolean) => void;
  toggleSearch: () => void;
  isImportOpen: () => boolean;
  setImportOpen: (open: boolean) => void;
  subscribe: (listener: () => void) => () => void;
}
