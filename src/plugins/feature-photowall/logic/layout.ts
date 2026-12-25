import type {
  ArchiveEntry,
  ArchiveSourceRef,
  CanvasItem,
  IndexedEntrySummary,
  Point2D,
} from '@shared/domain';

export const DEFAULT_GRID_COLUMNS = 6;
export const DEFAULT_LAYOUT_GAP = 24;
export const DEFAULT_CELL_WIDTH = 220;
export const DEFAULT_CELL_HEIGHT = 170;

function normalizeColumns(columns: number): number {
  return Math.max(1, Math.floor(columns));
}

function normalizeGap(gap: number): number {
  return Math.max(0, gap);
}

/**
 * Converts a single indexed entry summary into a positioned CanvasItem.
 */
export function entryToCanvasItem(
  entry: IndexedEntrySummary,
  index: number,
  columns = DEFAULT_GRID_COLUMNS,
  archiveSource: ArchiveSourceRef | null = null,
): CanvasItem {
  const safeColumns = normalizeColumns(columns);
  const safeIndex = Math.max(0, Math.floor(index));
  const col = safeIndex % safeColumns;
  const row = Math.floor(safeIndex / safeColumns);

  return {
    id: entry.id,
    kind: entry.kind,
    title: entry.name,
    sourcePath: entry.path,
    archiveSource,
    mimeType: entry.mimeType,
    position: {
      x: col * (DEFAULT_CELL_WIDTH + DEFAULT_LAYOUT_GAP),
      y: row * (DEFAULT_CELL_HEIGHT + DEFAULT_LAYOUT_GAP),
    },
    size: {
      width: DEFAULT_CELL_WIDTH,
      height: DEFAULT_CELL_HEIGHT,
    },
    rotation: 0,
    zIndex: 0,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {
      size: entry.size,
      mtimeMs: entry.mtimeMs,
    },
  };
}

/**
 * Converts an archive entry into a virtual CanvasItem carrying archiveSource metadata.
 */
export function archiveEntryToCanvasItem(
  entry: ArchiveEntry,
  archivePath: string,
  index: number,
  columns = DEFAULT_GRID_COLUMNS,
  origin: Point2D = { x: 0, y: 0 },
): CanvasItem {
  const safeColumns = normalizeColumns(columns);
  const safeIndex = Math.max(0, Math.floor(index));
  const col = safeIndex % safeColumns;
  const row = Math.floor(safeIndex / safeColumns);

  return {
    id: `archive:${archivePath}::${entry.entryPath}`,
    kind: entry.isImage ? 'image' : entry.isDir ? 'folder' : 'file',
    title: entry.name,
    sourcePath: null,
    archiveSource: {
      archivePath,
      entryPath: entry.entryPath,
    },
    mimeType: entry.mimeType,
    position: {
      x: origin.x + col * (DEFAULT_CELL_WIDTH + DEFAULT_LAYOUT_GAP),
      y: origin.y + row * (DEFAULT_CELL_HEIGHT + DEFAULT_LAYOUT_GAP),
    },
    size: {
      width: DEFAULT_CELL_WIDTH,
      height: DEFAULT_CELL_HEIGHT,
    },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {
      size: entry.size,
      virtual: true,
    },
  };
}

/**
 * Arranges items in a non-overlapping row-aligned grid layout.
 */
export function computeGridLayout(
  items: readonly CanvasItem[],
  columns = DEFAULT_GRID_COLUMNS,
  gap = DEFAULT_LAYOUT_GAP,
): CanvasItem[] {
  if (items.length === 0) {
    return [];
  }

  const safeColumns = normalizeColumns(columns);
  const safeGap = normalizeGap(gap);

  let maxColWidth = DEFAULT_CELL_WIDTH;
  for (const item of items) {
    if (item.size.width > maxColWidth) {
      maxColWidth = item.size.width;
    }
  }

  const result: CanvasItem[] = new Array(items.length);
  let currentY = 0;

  for (let rowStart = 0; rowStart < items.length; rowStart += safeColumns) {
    const rowEnd = Math.min(rowStart + safeColumns, items.length);
    let rowHeight = 0;

    for (let i = rowStart; i < rowEnd; i += 1) {
      const item = items[i];
      if (!item) {
        continue;
      }
      if (item.size.height > rowHeight) {
        rowHeight = item.size.height;
      }
    }

    for (let i = rowStart; i < rowEnd; i += 1) {
      const item = items[i];
      if (!item) {
        continue;
      }
      const col = i - rowStart;
      result[i] = {
        ...item,
        position: {
          x: col * (maxColWidth + safeGap),
          y: currentY,
        },
      };
    }

    currentY += rowHeight + safeGap;
  }

  return result;
}

/**
 * Arranges items in a non-overlapping masonry layout by placing each item
 * into the shortest column.
 */
export function computeMasonryLayout(
  items: readonly CanvasItem[],
  columns = DEFAULT_GRID_COLUMNS,
  gap = DEFAULT_LAYOUT_GAP,
): CanvasItem[] {
  if (items.length === 0) {
    return [];
  }

  const safeColumns = normalizeColumns(columns);
  const safeGap = normalizeGap(gap);

  let columnWidth = DEFAULT_CELL_WIDTH;
  for (const item of items) {
    if (item.size.width > columnWidth) {
      columnWidth = item.size.width;
    }
  }

  const columnHeights = new Array<number>(safeColumns).fill(0);
  const result: CanvasItem[] = new Array(items.length);

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) {
      continue;
    }

    let targetCol = 0;
    let minHeight = columnHeights[0] ?? 0;
    for (let col = 1; col < safeColumns; col += 1) {
      const height = columnHeights[col] ?? 0;
      if (height < minHeight) {
        minHeight = height;
        targetCol = col;
      }
    }

    result[i] = {
      ...item,
      position: {
        x: targetCol * (columnWidth + safeGap),
        y: minHeight,
      },
    };

    columnHeights[targetCol] = minHeight + item.size.height + safeGap;
  }

  return result;
}
