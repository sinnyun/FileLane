import type { CanvasItem, Point2D } from '@shared/domain';
import { getCollapsedIds } from './containers';
import type { SwimlaneOptions, SwimlaneResult } from '../types';
import { DEFAULT_LANE_GAP, DEFAULT_LANE_HEADER } from '../types';

export const DEFAULT_SWIMLANE_LANE_KEY = 'stage';
export const DEFAULT_SWIMLANE_TITLE = 'Unassigned';
export const SWIMLANE_GROUP_PREFIX = 'swimlane:';

/**
 * Resolves the lane key of an item. Uses `metadata.stage` (configurable via
 * `laneKey`) when present; otherwise falls back to the default lane.
 */
export function resolveLaneKey(item: CanvasItem, laneKey = DEFAULT_SWIMLANE_LANE_KEY): string {
  const raw = item.metadata[laneKey];
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return DEFAULT_SWIMLANE_TITLE;
}

function compareLaneKeys(a: string, b: string): number {
  if (a === DEFAULT_SWIMLANE_TITLE) {
    return 1;
  }
  if (b === DEFAULT_SWIMLANE_TITLE) {
    return -1;
  }
  return a.localeCompare(b);
}

/**
 * Computes a swimlane layout from canvas items.
 *
 * - Lanes are materialized as `group` items with `metadata.swimlane === true`
 *   and id `swimlane:<key>` (reused when already present in `items`).
 * - Horizontal orientation: lanes stack top→bottom, members flow left→right.
 * - Vertical orientation: lanes sit left→right, members flow top→bottom.
 * - Members reference their lane through `parentGroupId`; live positions are
 *   absolute world coordinates.
 * - Items that already are swimlane containers, collapsed containers or
 *   non-member group containers are left untouched.
 */
export function computeSwimlaneLayout(
  items: ReadonlyMap<string, CanvasItem>,
  options: SwimlaneOptions = {},
): SwimlaneResult {
  const orientation = options.orientation ?? 'horizontal';
  const laneKey = options.laneKey ?? DEFAULT_SWIMLANE_LANE_KEY;
  const laneGap = Math.max(0, options.laneGap ?? DEFAULT_LANE_GAP);
  const headerSize = Math.max(0, options.headerSize ?? DEFAULT_LANE_HEADER);
  const nodeGap = Math.max(0, options.nodeGap ?? 24);
  const padding = Math.max(0, options.padding ?? 16);
  const origin: Point2D = options.origin ?? { x: 0, y: 0 };
  const minLaneSize = Math.max(0, options.minLaneSize ?? 160);

  const collapsedIds = new Set(getCollapsedIds(items));
  const isSwimlaneContainer = (item: CanvasItem): boolean =>
    item.metadata.swimlane === true;
  const isProtectedContainer = (item: CanvasItem): boolean =>
    (item.kind === 'group' || item.kind === 'folder') &&
    !isSwimlaneContainer(item);

  // Group members by lane key in stable discovery order.
  const buckets = new Map<string, CanvasItem[]>();
  const laneOrder: string[] = [];
  for (const item of items.values()) {
    if (isSwimlaneContainer(item) || isProtectedContainer(item)) {
      continue;
    }
    if (collapsedIds.size > 0 && hasCollapsedAncestor(item, items, collapsedIds)) {
      continue;
    }
    const key = options.resolveLane ? options.resolveLane(item) : resolveLaneKey(item, laneKey);
    if (!buckets.has(key)) {
      buckets.set(key, []);
      laneOrder.push(key);
    }
    buckets.get(key)?.push(item);
  }

  // Stable order: named lanes sorted alphabetically, "Unassigned" last.
  laneOrder.sort(compareLaneKeys);
  if (options.laneOrder && options.laneOrder.length > 0) {
    const priority = new Map(options.laneOrder.map((key, index) => [key, index]));
    laneOrder.sort((a, b) => {
      const pa = priority.get(a) ?? Number.MAX_SAFE_INTEGER;
      const pb = priority.get(b) ?? Number.MAX_SAFE_INTEGER;
      if (pa !== pb) {
        return pa - pb;
      }
      return compareLaneKeys(a, b);
    });
  }

  const lanes: CanvasItem[] = [];
  const members: CanvasItem[] = [];

  if (orientation === 'horizontal') {
    let cursorY = origin.y;
    for (const key of laneOrder) {
      const laneItems = buckets.get(key) ?? [];
      const laneId = `${SWIMLANE_GROUP_PREFIX}${key}`;
      const previous = items.get(laneId);
      let cursorX = origin.x + padding;
      let maxHeight = minLaneSize;
      for (const item of laneItems) {
        maxHeight = Math.max(maxHeight, item.size.height);
        members.push({
          ...item,
          parentGroupId: laneId,
          position: { x: cursorX, y: cursorY + headerSize + padding },
        });
        cursorX += item.size.width + nodeGap;
      }
      const contentWidth = cursorX - nodeGap - (origin.x + padding);
      const width = Math.max(
        minLaneSize,
        padding * 2 + Math.max(0, contentWidth),
      );
      const height = headerSize + padding * 2 + maxHeight;
      lanes.push({
        id: laneId,
        kind: 'group',
        title: key,
        sourcePath: null,
        archiveSource: null,
        mimeType: null,
        position: { x: origin.x, y: cursorY },
        size: { width, height },
        rotation: 0,
        zIndex: -10,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {
          ...(previous?.metadata ?? {}),
          swimlane: true,
          swimlaneKey: key,
          swimlaneOrientation: orientation,
          swimlaneOrder: laneOrder.indexOf(key),
        },
      });
      cursorY += height + laneGap;
    }
  } else {
    let cursorX = origin.x;
    for (const key of laneOrder) {
      const laneItems = buckets.get(key) ?? [];
      const laneId = `${SWIMLANE_GROUP_PREFIX}${key}`;
      const previous = items.get(laneId);
      let cursorY = origin.y + headerSize + padding;
      let maxWidth = minLaneSize;
      for (const item of laneItems) {
        maxWidth = Math.max(maxWidth, item.size.width);
        members.push({
          ...item,
          parentGroupId: laneId,
          position: { x: cursorX + padding, y: cursorY },
        });
        cursorY += item.size.height + nodeGap;
      }
      const contentHeight = cursorY - nodeGap - (origin.y + headerSize + padding);
      const height = Math.max(
        minLaneSize,
        headerSize + padding * 2 + Math.max(0, contentHeight),
      );
      const width = padding * 2 + maxWidth;
      lanes.push({
        id: laneId,
        kind: 'group',
        title: key,
        sourcePath: null,
        archiveSource: null,
        mimeType: null,
        position: { x: cursorX, y: origin.y },
        size: { width, height },
        rotation: 0,
        zIndex: -10,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {
          ...(previous?.metadata ?? {}),
          swimlane: true,
          swimlaneKey: key,
          swimlaneOrientation: orientation,
          swimlaneOrder: laneOrder.indexOf(key),
        },
      });
      cursorX += width + laneGap;
    }
  }

  return { lanes, members, laneIdsByKey: new Map(laneOrder.map((key) => [key, `${SWIMLANE_GROUP_PREFIX}${key}`])) };
}

function hasCollapsedAncestor(
  item: CanvasItem,
  items: ReadonlyMap<string, CanvasItem>,
  collapsedIds: ReadonlySet<string>,
): boolean {
  let current = item;
  let guard = 0;
  while (current.parentGroupId && guard < 100) {
    guard += 1;
    if (collapsedIds.has(current.parentGroupId)) {
      return true;
    }
    const parent = items.get(current.parentGroupId);
    if (!parent) {
      break;
    }
    current = parent;
  }
  return false;
}
