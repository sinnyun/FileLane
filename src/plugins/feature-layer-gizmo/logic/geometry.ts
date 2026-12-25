import type { CanvasItem, Point2D, Viewport } from '@shared/domain';
import type {
  AlignMode,
  GizmoHandle,
  ItemMoveUpdate,
  ItemResizeUpdate,
  SelectionBounds,
} from '../types';

export const DEFAULT_MIN_SIZE = 24;

export function worldToScreen(point: Point2D, viewport: Viewport): Point2D {
  return {
    x: point.x * viewport.zoom + viewport.x,
    y: point.y * viewport.zoom + viewport.y,
  };
}

export function screenToWorld(point: Point2D, viewport: Viewport): Point2D {
  const zoom = viewport.zoom || 1;
  return {
    x: (point.x - viewport.x) / zoom,
    y: (point.y - viewport.y) / zoom,
  };
}

export function computeWorldBounds(items: readonly CanvasItem[]): SelectionBounds | null {
  if (items.length === 0) {
    return null;
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const item of items) {
    const itemMinX = item.position.x;
    const itemMinY = item.position.y;
    const itemMaxX = item.position.x + item.size.width;
    const itemMaxY = item.position.y + item.size.height;

    if (itemMinX < minX) minX = itemMinX;
    if (itemMinY < minY) minY = itemMinY;
    if (itemMaxX > maxX) maxX = itemMaxX;
    if (itemMaxY > maxY) maxY = itemMaxY;
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

export function computeScreenBounds(
  items: readonly CanvasItem[],
  viewport: Viewport,
): SelectionBounds | null {
  const worldBounds = computeWorldBounds(items);
  if (!worldBounds) {
    return null;
  }
  const topLeft = worldToScreen({ x: worldBounds.x, y: worldBounds.y }, viewport);
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: worldBounds.width * viewport.zoom,
    height: worldBounds.height * viewport.zoom,
  };
}

/**
 * Resizes a bounding box from a corner handle, anchoring the opposite corner.
 */
export function resizeBoundsFromHandle(
  startBounds: SelectionBounds,
  handle: GizmoHandle,
  deltaX: number,
  deltaY: number,
  minSize = DEFAULT_MIN_SIZE,
): SelectionBounds {
  const safeMin = Math.max(1, minSize);
  let x = startBounds.x;
  let y = startBounds.y;
  let width = startBounds.width;
  let height = startBounds.height;

  switch (handle) {
    case 'se': {
      width = Math.max(safeMin, startBounds.width + deltaX);
      height = Math.max(safeMin, startBounds.height + deltaY);
      break;
    }
    case 'sw': {
      const nextWidth = Math.max(safeMin, startBounds.width - deltaX);
      x = startBounds.x + (startBounds.width - nextWidth);
      width = nextWidth;
      height = Math.max(safeMin, startBounds.height + deltaY);
      break;
    }
    case 'ne': {
      width = Math.max(safeMin, startBounds.width + deltaX);
      const nextHeight = Math.max(safeMin, startBounds.height - deltaY);
      y = startBounds.y + (startBounds.height - nextHeight);
      height = nextHeight;
      break;
    }
    case 'nw': {
      const nextWidth = Math.max(safeMin, startBounds.width - deltaX);
      const nextHeight = Math.max(safeMin, startBounds.height - deltaY);
      x = startBounds.x + (startBounds.width - nextWidth);
      y = startBounds.y + (startBounds.height - nextHeight);
      width = nextWidth;
      height = nextHeight;
      break;
    }
  }

  return { x, y, width, height };
}

/**
 * Maps resized selection bounds back onto individual CanvasItems, preserving
 * anchor positions for NW/NE/SW handles.
 */
export function computeResizedItems(
  items: readonly CanvasItem[],
  startBounds: SelectionBounds,
  nextBounds: SelectionBounds,
  handle: GizmoHandle,
  minItemSize = DEFAULT_MIN_SIZE,
): ItemResizeUpdate[] {
  if (items.length === 0) {
    return [];
  }

  const safeMin = Math.max(1, minItemSize);
  const scaleX = startBounds.width > 0 ? nextBounds.width / startBounds.width : 1;
  const scaleY = startBounds.height > 0 ? nextBounds.height / startBounds.height : 1;
  const movePosition = handle === 'nw' || handle === 'ne' || handle === 'sw' || items.length > 1;

  return items.map((item) => {
    const nextWidth = Math.max(safeMin, Math.round(item.size.width * scaleX));
    const nextHeight = Math.max(safeMin, Math.round(item.size.height * scaleY));

    if (!movePosition) {
      return {
        id: item.id,
        size: { width: nextWidth, height: nextHeight },
      };
    }

    const relX = item.position.x - startBounds.x;
    const relY = item.position.y - startBounds.y;
    const nextX = Math.round(nextBounds.x + relX * scaleX);
    const nextY = Math.round(nextBounds.y + relY * scaleY);

    return {
      id: item.id,
      size: { width: nextWidth, height: nextHeight },
      position: { x: nextX, y: nextY },
    };
  });
}

/**
 * Computes item positions to align a selection of items to a given edge or center axis.
 */
export function computeAlignmentMoves(
  items: readonly CanvasItem[],
  mode: AlignMode,
): ItemMoveUpdate[] {
  if (items.length < 2) {
    return [];
  }

  const bounds = computeWorldBounds(items);
  if (!bounds) {
    return [];
  }

  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;

  return items.map((item) => {
    let x = item.position.x;
    let y = item.position.y;

    switch (mode) {
      case 'left':
        x = bounds.x;
        break;
      case 'center':
        x = Math.round(centerX - item.size.width / 2);
        break;
      case 'right':
        x = right - item.size.width;
        break;
      case 'top':
        y = bounds.y;
        break;
      case 'middle':
        y = Math.round(centerY - item.size.height / 2);
        break;
      case 'bottom':
        y = bottom - item.size.height;
        break;
    }

    return {
      id: item.id,
      position: { x, y },
    };
  });
}
