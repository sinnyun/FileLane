import type { CanvasItem, Point2D, Size2D } from '@shared/domain';

/**
 * Directory card size policy:
 * - `preserve`: legacy/unspecified cards keep their existing dimensions
 * - `auto`: size follows direct item count via `DIRECTORY_TIERS`
 * - `manual`: user manually resized; auto updates will not override
 */
export type DirectorySizePolicy = 'preserve' | 'auto' | 'manual';

export const DIRECTORY_MIN_WIDTH = 180;
export const DIRECTORY_MIN_HEIGHT = 100;
export const DIRECTORY_MAX_WIDTH = 560;
export const DIRECTORY_MAX_HEIGHT = 500;
export const DIRECTORY_EMPTY_WIDTH = 200;
export const DIRECTORY_EMPTY_HEIGHT = 100;
export const DIRECTORY_MAX_VISIBLE_COLUMNS = 5;
export const DIRECTORY_MAX_VISIBLE_ROWS = 4;
export const DIRECTORY_MAX_VISIBLE_ITEMS =
  DIRECTORY_MAX_VISIBLE_COLUMNS * DIRECTORY_MAX_VISIBLE_ROWS; // 20
export const DEFAULT_COLLISION_GAP = 24;

export interface DirectorySizeTier {
  readonly columns: number;
  readonly rows: number;
  readonly width: number;
  readonly height: number;
  readonly scrolls: boolean;
}

/**
 * Exact Arklane directory card tier table based on direct child count.
 * Up to 20 items (5x4) fit without scrolling; 21+ enable internal scroll.
 */
export function getDirectoryTier(count: number): DirectorySizeTier {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (safe === 0) {
    return {
      columns: 0,
      rows: 0,
      width: DIRECTORY_EMPTY_WIDTH,
      height: DIRECTORY_EMPTY_HEIGHT,
      scrolls: false,
    };
  }
  if (safe === 1) {
    return { columns: 1, rows: 1, width: 180, height: 180, scrolls: false };
  }
  if (safe === 2) {
    return { columns: 2, rows: 1, width: 240, height: 180, scrolls: false };
  }
  if (safe <= 4) {
    return { columns: 2, rows: 2, width: 240, height: 280, scrolls: false };
  }
  if (safe <= 6) {
    return { columns: 3, rows: 2, width: 340, height: 280, scrolls: false };
  }
  if (safe <= 9) {
    return { columns: 3, rows: 3, width: 340, height: 390, scrolls: false };
  }
  if (safe <= 12) {
    return { columns: 4, rows: 3, width: 450, height: 390, scrolls: false };
  }
  if (safe <= 16) {
    return { columns: 4, rows: 4, width: 450, height: 500, scrolls: false };
  }
  if (safe <= 20) {
    return { columns: 5, rows: 4, width: 560, height: 500, scrolls: false };
  }
  return {
    columns: DIRECTORY_MAX_VISIBLE_COLUMNS,
    rows: DIRECTORY_MAX_VISIBLE_ROWS,
    width: DIRECTORY_MAX_WIDTH,
    height: DIRECTORY_MAX_HEIGHT,
    scrolls: true,
  };
}

export function clampDirectorySize(size: Size2D): Size2D {
  const width = Number.isFinite(size.width)
    ? Math.max(DIRECTORY_MIN_WIDTH, Math.min(DIRECTORY_MAX_WIDTH, size.width))
    : DIRECTORY_EMPTY_WIDTH;
  const height = Number.isFinite(size.height)
    ? Math.max(DIRECTORY_MIN_HEIGHT, Math.min(DIRECTORY_MAX_HEIGHT, size.height))
    : DIRECTORY_EMPTY_HEIGHT;
  return { width, height };
}

export function getDirectorySizeForCount(count: number): Size2D {
  const tier = getDirectoryTier(count);
  return clampDirectorySize({ width: tier.width, height: tier.height });
}

export function readDirectorySizePolicy(
  metadata: Readonly<Record<string, unknown>> | undefined,
): DirectorySizePolicy {
  const raw = metadata?.sizePolicy;
  if (raw === 'auto' || raw === 'manual' || raw === 'preserve') {
    return raw;
  }
  return 'preserve';
}

export function isDirectoryAutoSized(
  metadata: Readonly<Record<string, unknown>> | undefined,
): boolean {
  return readDirectorySizePolicy(metadata) === 'auto';
}

export type AutoSizeAction = 'noop' | 'apply' | 'defer-shrink';

/**
 * Decides whether an auto-sized directory card should resize now:
 * first/growth applies immediately, shrinking can be deferred to avoid jitter.
 */
export function planAutoSizeAction(
  current: Size2D | null | undefined,
  target: Size2D,
): AutoSizeAction {
  if (!current) {
    return 'apply';
  }
  const same =
    Math.abs(current.width - target.width) < 0.5 && Math.abs(current.height - target.height) < 0.5;
  if (same) {
    return 'noop';
  }
  if (target.width < current.width - 0.5 || target.height < current.height - 0.5) {
    return 'defer-shrink';
  }
  return 'apply';
}

export interface DirectoryScrollInfo {
  total: number;
  columns: number;
  visibleRows: number;
  firstVisibleRow: number;
  lastVisibleRow: number;
  lastVisibleIndex: number;
  remaining: number;
  atEnd: boolean;
  maxScroll: number;
  contentHeight: number;
}

export function computeDirectoryScrollInfo(
  total: number,
  columns: number,
  rowHeight: number,
  rowGap: number,
  viewportHeight: number,
  scrollTop: number,
): DirectoryScrollInfo {
  const safeTotal = Math.max(0, Math.floor(total));
  const safeCols = Math.max(1, Math.floor(columns));
  const safeRowH = Math.max(1, Number.isFinite(rowHeight) ? rowHeight : 1);
  const safeGap = Math.max(0, Number.isFinite(rowGap) ? rowGap : 0);
  const safeVpH = Math.max(0, Number.isFinite(viewportHeight) ? viewportHeight : 0);
  const stride = safeRowH + safeGap;
  const totalRows = Math.ceil(safeTotal / safeCols);
  const contentHeight = totalRows > 0 ? totalRows * stride - safeGap : 0;
  const maxScroll = Math.max(0, contentHeight - safeVpH);
  const clampedScroll = Math.max(
    0,
    Math.min(maxScroll, Number.isFinite(scrollTop) ? scrollTop : 0),
  );

  if (safeTotal === 0 || safeVpH <= 0) {
    return {
      total: safeTotal,
      columns: safeCols,
      visibleRows: 0,
      firstVisibleRow: 0,
      lastVisibleRow: 0,
      lastVisibleIndex: 0,
      remaining: safeTotal,
      atEnd: safeTotal === 0,
      maxScroll,
      contentHeight,
    };
  }

  const firstVisibleRow = Math.min(totalRows - 1, Math.floor(clampedScroll / stride));
  const lastVisibleRow = Math.min(
    totalRows - 1,
    Math.floor((clampedScroll + Math.max(0, safeVpH - 1)) / stride),
  );
  const visibleRows = Math.max(1, lastVisibleRow - firstVisibleRow + 1);
  const lastVisibleIndex = Math.min(safeTotal, (lastVisibleRow + 1) * safeCols);
  const remaining = Math.max(0, safeTotal - lastVisibleIndex);
  const atEnd = remaining === 0 || clampedScroll >= maxScroll - 2;

  return {
    total: safeTotal,
    columns: safeCols,
    visibleRows,
    firstVisibleRow,
    lastVisibleRow,
    lastVisibleIndex,
    remaining,
    atEnd,
    maxScroll,
    contentHeight,
  };
}

/**
 * Computes minimum-displacement collision avoidance patches when `anchorId`
 * resizes to `anchorPos` + `anchorSize`. Locked neighbors and children inside
 * the anchor container are never pushed.
 */
export function computeCollisionAvoidancePatches(
  items: ReadonlyMap<string, CanvasItem>,
  anchorId: string,
  anchorPos: Point2D,
  anchorSize: Size2D,
  gap: number = DEFAULT_COLLISION_GAP,
): Array<{ id: string; position: Point2D }> {
  const anchor = items.get(anchorId);
  if (!anchor) {
    return [];
  }

  const aLeft = anchorPos.x - gap / 2;
  const aTop = anchorPos.y - gap / 2;
  const aRight = anchorPos.x + anchorSize.width + gap / 2;
  const aBottom = anchorPos.y + anchorSize.height + gap / 2;

  const patches: Array<{ id: string; position: Point2D }> = [];

  for (const item of items.values()) {
    if (
      item.id === anchorId ||
      item.parentGroupId === anchorId ||
      item.metadata.locked === true ||
      item.metadata.positionLocked === true ||
      item.metadata.swimlane === true
    ) {
      continue;
    }

    const bLeft = item.position.x - gap / 2;
    const bTop = item.position.y - gap / 2;
    const bRight = item.position.x + item.size.width + gap / 2;
    const bBottom = item.position.y + item.size.height + gap / 2;

    if (aRight <= bLeft || aLeft >= bRight || aBottom <= bTop || aTop >= bBottom) {
      continue;
    }

    const pushRight = aRight - bLeft;
    const pushLeft = bRight - aLeft;
    const pushDown = aBottom - bTop;
    const pushUp = bBottom - aTop;
    const minPush = Math.min(pushRight, pushLeft, pushDown, pushUp);

    let dx = 0;
    let dy = 0;
    if (minPush === pushRight) {
      dx = pushRight;
    } else if (minPush === pushLeft) {
      dx = -pushLeft;
    } else if (minPush === pushDown) {
      dy = pushDown;
    } else {
      dy = -pushUp;
    }

    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      patches.push({
        id: item.id,
        position: {
          x: Math.round(item.position.x + dx),
          y: Math.round(item.position.y + dy),
        },
      });
    }
  }

  return patches;
}

/**
 * Tile layout metrics tuned so every auto-size tier (`1..20`) fits its exact
 * `columns x rows` grid cleanly inside the card without showing a scrollbar.
 */
export const AUTO_FIT_GRID_METRICS = {
  /** Padding inside `.fl-rf-folder-body` (12px * 2 = 24px). */
  bodyPadX: 24,
  /** Header + modes bar + gaps estimate subtracted from total card height. */
  chromeHeight: 82,
  gap: 12,
  tileSize: 84,
  tileRowHeight: 101,
} as const;
