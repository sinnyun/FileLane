import type { AssistGuide, GuideComputer, SnapResult } from '@core/services/assist.service';
import type { Point2D } from '@shared/domain';

export interface SnapRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnapSize {
  width: number;
  height: number;
}

export interface DragSnapInput {
  /** Raw (unsnapped) positions emitted for every actively dragged node. */
  rawPositions: ReadonlyMap<string, Point2D>;
  /** Sizes of the dragged nodes, indexed by id. */
  sizes: ReadonlyMap<string, SnapSize>;
  /** Rectangles of every node that is not part of the drag. */
  others: readonly SnapRect[];
  computeGuides: GuideComputer;
  threshold?: number;
}

export interface DragSnapResult {
  /** Snapped positions for every id present in `rawPositions`. */
  positions: Map<string, Point2D>;
  guides: AssistGuide[];
  dx: number;
  dy: number;
}

export function unionRects(rects: readonly SnapRect[]): SnapRect | null {
  if (rects.length === 0) {
    return null;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of rects) {
    if (rect.x < minX) minX = rect.x;
    if (rect.y < minY) minY = rect.y;
    if (rect.x + rect.width > maxX) maxX = rect.x + rect.width;
    if (rect.y + rect.height > maxY) maxY = rect.y + rect.height;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Computes Figma-style snap corrections for an in-progress node drag.
 *
 * The moving rectangle is the union of all dragged nodes (single-node drags
 * are simply a union of one). `computeGuides` is `ctx.assist.computeGuides`,
 * which returns `{ dx: 0, dy: 0, guides: [] }` when no guide computer is
 * registered, so snapping degrades to a plain no-op.
 */
export function snapDragPositions(input: DragSnapInput): DragSnapResult {
  const positions = new Map<string, Point2D>();
  for (const [id, position] of input.rawPositions) {
    positions.set(id, { x: position.x, y: position.y });
  }

  const movingRects: SnapRect[] = [];
  for (const [id, position] of input.rawPositions) {
    const size = input.sizes.get(id) ?? { width: 0, height: 0 };
    movingRects.push({ x: position.x, y: position.y, width: size.width, height: size.height });
  }
  const moving = unionRects(movingRects);
  if (!moving) {
    return { positions, guides: [], dx: 0, dy: 0 };
  }

  let snap: SnapResult;
  try {
    snap = input.computeGuides(moving, input.others, input.threshold ?? 6);
  } catch {
    return { positions, guides: [], dx: 0, dy: 0 };
  }

  const dx = Number.isFinite(snap.dx) ? snap.dx : 0;
  const dy = Number.isFinite(snap.dy) ? snap.dy : 0;
  const guides = Array.isArray(snap.guides) ? snap.guides : [];
  if (dx !== 0 || dy !== 0) {
    for (const [id, position] of positions) {
      const shifted: Point2D = { x: position.x + dx, y: position.y + dy };
      positions.set(id, shifted);
    }
  }
  return { positions, guides, dx, dy };
}
