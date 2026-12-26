import type { CanvasItem, CanvasRelation } from '@shared/domain';
import type { CollapsedContainerInfo, ProxiedRelation, RectBounds } from '../types';

export function isCollapsedContainer(item: CanvasItem | undefined): boolean {
  if (!item) {
    return false;
  }
  return item.metadata.collapsed === true;
}

export function isContainerKind(item: CanvasItem): boolean {
  return item.kind === 'group' || item.kind === 'folder';
}

/** True when a group item is a generated swimlane track. */
export function isSwimlaneItem(item: CanvasItem | undefined): boolean {
  return item !== undefined && item.kind === 'group' && item.metadata.swimlane === true;
}

function buildChildrenIndex(items: ReadonlyMap<string, CanvasItem>): Map<string, string[]> {
  const childrenByParent = new Map<string, string[]>();
  for (const item of items.values()) {
    if (!item.parentGroupId) {
      continue;
    }
    const list = childrenByParent.get(item.parentGroupId);
    if (list) {
      list.push(item.id);
    } else {
      childrenByParent.set(item.parentGroupId, [item.id]);
    }
  }
  return childrenByParent;
}

function collectDescendantIdsFromIndex(
  childrenByParent: ReadonlyMap<string, string[]>,
  containerId: string,
): string[] {
  const visited = new Set<string>([containerId]);
  const result: string[] = [];
  let head = 0;
  const queue: string[] = [containerId];
  while (head < queue.length) {
    const current = queue[head++];
    if (!current) {
      continue;
    }
    for (const childId of childrenByParent.get(current) ?? []) {
      if (visited.has(childId)) {
        continue;
      }
      visited.add(childId);
      result.push(childId);
      queue.push(childId);
    }
  }
  return result;
}

/**
 * Returns all transitive descendant ids of the given container, using the
 * `parentGroupId` chain. Cycle-safe.
 */
export function collectDescendantIds(
  items: ReadonlyMap<string, CanvasItem>,
  containerId: string,
): string[] {
  return collectDescendantIdsFromIndex(buildChildrenIndex(items), containerId);
}

/**
 * All collapsed container ids currently present in the item map.
 */
export function getCollapsedIds(items: ReadonlyMap<string, CanvasItem>): string[] {
  const ids: string[] = [];
  for (const item of items.values()) {
    if (isContainerKind(item) && isCollapsedContainer(item)) {
      ids.push(item.id);
    }
  }
  return ids;
}

/**
 * Every item id hidden behind at least one collapsed ancestor container.
 */
export function computeHiddenIds(
  items: ReadonlyMap<string, CanvasItem>,
  collapsedIds: ReadonlySet<string>,
): Set<string> {
  const hidden = new Set<string>();
  if (collapsedIds.size === 0) {
    return hidden;
  }
  const childrenByParent = buildChildrenIndex(items);
  for (const containerId of collapsedIds) {
    if (!items.has(containerId)) {
      continue;
    }
    for (const descendantId of collectDescendantIdsFromIndex(childrenByParent, containerId)) {
      hidden.add(descendantId);
    }
  }
  return hidden;
}

/**
 * Finds the outermost (top-level) collapsed ancestor that hides `itemId`.
 */
export function findCollapsedAncestor(
  items: ReadonlyMap<string, CanvasItem>,
  itemId: string,
  collapsedIds: ReadonlySet<string>,
): string | null {
  let current = items.get(itemId);
  let directCollapsed: string | null = null;
  let guard = 0;
  const chain: string[] = [];
  while (current?.parentGroupId && guard < 100) {
    guard += 1;
    const parentId = current.parentGroupId;
    chain.push(parentId);
    if (collapsedIds.has(parentId)) {
      directCollapsed = parentId;
    }
    current = items.get(parentId);
  }
  if (!directCollapsed) {
    return null;
  }
  // Prefer the outermost collapsed container in the chain so nested collapses
  // collapse into one visible card.
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const candidate = chain[i];
    if (candidate && collapsedIds.has(candidate)) {
      return candidate;
    }
  }
  return directCollapsed;
}

/**
 * Redirects relation endpoints hidden inside collapsed containers to the
 * collapsed container itself. Relations entirely inside a collapsed container
 * are dropped (both endpoints collapse to the same card).
 */
export function computeProxiedRelations(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  collapsedIds: ReadonlySet<string>,
): ProxiedRelation[] {
  const result: ProxiedRelation[] = [];
  for (const relation of relations.values()) {
    const sourceProxiedTo = findCollapsedAncestor(items, relation.sourceId, collapsedIds);
    const targetProxiedTo = findCollapsedAncestor(items, relation.targetId, collapsedIds);
    if (
      sourceProxiedTo &&
      targetProxiedTo &&
      sourceProxiedTo === targetProxiedTo
    ) {
      // Fully internal edge — hidden with its endpoints.
      continue;
    }
    const sourceId = sourceProxiedTo ?? relation.sourceId;
    const targetId = targetProxiedTo ?? relation.targetId;
    if (!items.has(sourceId) || !items.has(targetId)) {
      continue;
    }
    result.push({
      id: relation.id,
      sourceId,
      targetId,
      kind: relation.kind,
      label: relation.label,
      sourceProxied: sourceProxiedTo !== null,
      targetProxied: targetProxiedTo !== null,
      original: relation,
    });
  }
  return result;
}

export function computeUnionBounds(rects: readonly RectBounds[]): RectBounds | null {
  if (rects.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

/**
 * Bounds + hidden count for every collapsed container, so the renderer can
 * draw a summary card spanning the whole collapsed sub-flow.
 */
export function computeCollapsedInfo(
  items: ReadonlyMap<string, CanvasItem>,
  collapsedIds: ReadonlySet<string>,
): Map<string, CollapsedContainerInfo> {
  const info = new Map<string, CollapsedContainerInfo>();
  if (collapsedIds.size === 0) {
    return info;
  }
  const childrenByParent = buildChildrenIndex(items);
  for (const containerId of collapsedIds) {
    const container = items.get(containerId);
    if (!container) {
      continue;
    }
    const descendantIds = collectDescendantIdsFromIndex(childrenByParent, containerId);
    const rects: RectBounds[] = [
      {
        x: container.position.x,
        y: container.position.y,
        width: container.size.width,
        height: container.size.height,
      },
    ];
    for (const descendantId of descendantIds) {
      const descendant = items.get(descendantId);
      if (descendant) {
        rects.push({
          x: descendant.position.x,
          y: descendant.position.y,
          width: descendant.size.width,
          height: descendant.size.height,
        });
      }
    }
    const bounds = computeUnionBounds(rects);
    if (bounds) {
      info.set(containerId, {
        id: containerId,
        hiddenCount: descendantIds.length,
        bounds,
      });
    }
  }
  return info;
}
