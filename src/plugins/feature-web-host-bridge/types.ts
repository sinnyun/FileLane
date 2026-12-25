import type { CanvasItem, IndexedEntrySummary } from '@shared/domain';

export interface WebIndexEntry extends IndexedEntrySummary {
  /** Object URL (blob:) created for real picked local files so images preview in browser. */
  previewUrl: string | null;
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
