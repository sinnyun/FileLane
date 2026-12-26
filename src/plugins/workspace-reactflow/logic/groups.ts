import type { CanvasItem, CanvasItemKind, Point2D, Size2D } from '@shared/domain';

export const GROUP_LIKE_KINDS: readonly CanvasItemKind[] = ['group', 'folder'];

export function isGroupLikeKind(kind: CanvasItemKind): boolean {
  return GROUP_LIKE_KINDS.includes(kind);
}

export interface RectLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MovedNodeSnapshot {
  id: string;
  kind: CanvasItemKind;
  position: Point2D;
  size: Size2D;
  parentGroupId: string | null;
}

export interface ReparentRequest {
  id: string;
  parentGroupId: string | null;
  position: Point2D;
}

/**
 * Finds the smallest-area group/folder item whose bounds contain `point`,
 * excluding the node itself.
 */
export function findContainingGroup(
  point: Point2D,
  selfId: string,
  items: ReadonlyMap<string, CanvasItem>,
): CanvasItem | null {
  let best: CanvasItem | null = null;
  let bestArea = Infinity;
  for (const item of items.values()) {
    if (item.id === selfId || !isGroupLikeKind(item.kind)) {
      continue;
    }
    const { x, y } = item.position;
    const width = item.size.width;
    const height = item.size.height;
    if (point.x < x || point.x > x + width || point.y < y || point.y > y + height) {
      continue;
    }
    const area = width * height;
    if (area < bestArea) {
      best = item;
      bestArea = area;
    }
  }
  return best;
}

/**
 * Auto-expand / attach-to-parent behaviour: after a drag, every moved
 * non-group node whose center sits inside a group/folder gets that group as
 * its `parentGroupId` (or `null` when dropped outside). Top-level folders can
 * also attach to swimlane tracks (never into other regular folders/groups).
 * Positions stay in absolute world coordinates.
 */
export function computeReparents(
  moved: readonly MovedNodeSnapshot[],
  items: ReadonlyMap<string, CanvasItem>,
): ReparentRequest[] {
  const reparents: ReparentRequest[] = [];
  for (const node of moved) {
    const selfItem = items.get(node.id);
    if (selfItem?.metadata.swimlane === true || node.kind === 'group') {
      continue;
    }
    const center: Point2D = {
      x: node.position.x + node.size.width / 2,
      y: node.position.y + node.size.height / 2,
    };
    const group = findContainingGroup(center, node.id, items);
    if (node.kind === 'folder') {
      const nextParentId = group?.metadata.swimlane === true ? group.id : null;
      const currentParent = node.parentGroupId ? items.get(node.parentGroupId) : undefined;
      if (node.parentGroupId && currentParent?.metadata.swimlane !== true) {
        continue;
      }
      if (nextParentId !== node.parentGroupId) {
        reparents.push({
          id: node.id,
          parentGroupId: nextParentId,
          position: { x: node.position.x, y: node.position.y },
        });
      }
      continue;
    }
    const nextParentId = group?.id ?? null;
    if (nextParentId !== node.parentGroupId) {
      reparents.push({
        id: node.id,
        parentGroupId: nextParentId,
        position: { x: node.position.x, y: node.position.y },
      });
    }
  }
  return reparents;
}

/** Counts children per parent group id, based on `parentGroupId`. */
export function countChildrenByGroup(items: ReadonlyMap<string, CanvasItem>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items.values()) {
    if (item.parentGroupId) {
      counts.set(item.parentGroupId, (counts.get(item.parentGroupId) ?? 0) + 1);
    }
  }
  return counts;
}
