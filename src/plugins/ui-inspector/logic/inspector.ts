import type { CanvasState } from '@core/services/state.service';
import type { LODLevel } from '@shared/domain';
import type { InspectorViewModel } from '../types';

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes === 0) {
    return '0 B';
  }
  const unitIndex = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    SIZE_UNITS.length - 1,
  );
  const value = bytes / Math.pow(1024, unitIndex);
  const formatted = unitIndex === 0 ? String(Math.round(value)) : value.toFixed(value >= 100 ? 0 : 1);
  return `${formatted} ${SIZE_UNITS[unitIndex]}`;
}

export function formatLodLabel(lod: LODLevel): string {
  switch (lod) {
    case 'lod0':
      return 'LOD0 (64px)';
    case 'lod1':
      return 'LOD1 (256px)';
    case 'lod2':
      return 'LOD2 (1024px)';
    case 'original':
      return 'Original';
  }
}

export function parseNumericInput(raw: string, fallback: number, min?: number): number {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return fallback;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  if (min !== undefined && parsed < min) {
    return min;
  }
  return Math.round(parsed);
}

export function buildInspectorViewModel(state: CanvasState): InspectorViewModel {
  const selectedIds = Array.from(state.selection).filter((id) => state.items.has(id));

  if (selectedIds.length === 0) {
    return {
      mode: 'empty',
      workspaceName: state.workspaceName,
      rootPath: state.rootPath,
      canvasItemCount: state.items.size,
      indexedTotalCount: state.indexedTotalCount,
      isScanning: state.isScanning,
    };
  }

  if (selectedIds.length === 1) {
    const item = state.items.get(selectedIds[0]);
    if (item) {
      const rawSize = item.metadata['size'];
      const formattedSize = typeof rawSize === 'number' ? formatFileSize(rawSize) : null;
      return {
        mode: 'single',
        item,
        lodLabel: formatLodLabel(item.loadedLod),
        formattedSize,
      };
    }
  }

  return {
    mode: 'multiple',
    count: selectedIds.length,
    selectedIds,
  };
}
