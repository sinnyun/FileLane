import type { CanvasItem } from '@shared/domain';
import { AUTO_FIT_GRID_METRICS } from '@shared/directorySize';

export const FOLDER_GRID_SIZE_KEY = 'folderGridTileSize';
export const DEFAULT_FOLDER_GRID_SIZE = AUTO_FIT_GRID_METRICS.tileSize;
export const MIN_FOLDER_GRID_SIZE = 48;
export const MAX_FOLDER_GRID_SIZE = 180;
export const FOLDER_GRID_SIZE_STEP = 4;

export function normalizeFolderGridSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_FOLDER_GRID_SIZE;
  return Math.max(MIN_FOLDER_GRID_SIZE, Math.min(MAX_FOLDER_GRID_SIZE,
    Math.round(value / FOLDER_GRID_SIZE_STEP) * FOLDER_GRID_SIZE_STEP));
}

export function readFolderGridSize(metadata: CanvasItem['metadata']): number {
  return normalizeFolderGridSize(metadata[FOLDER_GRID_SIZE_KEY]);
}

/** Keep the saved preferred size when a narrow pane temporarily limits the tile. */
export function folderGridMetrics(preferred: number, paneWidth: number) {
  const size = normalizeFolderGridSize(preferred);
  const available = Number.isFinite(paneWidth) ? Math.max(MIN_FOLDER_GRID_SIZE, Math.floor(paneWidth - 36)) : size;
  const effective = Math.min(size, available);
  return {
    size: effective,
    rowHeight: effective + AUTO_FIT_GRID_METRICS.tileRowHeight - AUTO_FIT_GRID_METRICS.tileSize,
    gap: AUTO_FIT_GRID_METRICS.gap,
  };
}