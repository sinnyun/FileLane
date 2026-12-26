import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';

export interface WebFileHandleLike {
  getFile: () => Promise<File>;
}

export interface WebIndexEntry extends IndexedEntrySummary {
  /** Object URL (blob:) created lazily for real picked local files so images preview in browser. */
  previewUrl: string | null;
  /** Optional raw File kept in memory for on-demand thumbnail generation in browser mode. */
  file?: File | null;
  /** Optional lazy FileSystemFileHandle so directory scans avoid eager per-file getFile() I/O. */
  fileHandle?: WebFileHandleLike | null;
}

export interface WebHostBridgeState {
  rootPath: string | null;
  entryCount: number;
  isRealDirectory: boolean;
  quickLookItem: CanvasItem | null;
  quickLookPreviewUrl: string | null;
  activeScanTaskIds: Set<string>;
}

export interface WebDirectoryPickerResult {
  rootName: string;
  entries: WebIndexEntry[];
}
