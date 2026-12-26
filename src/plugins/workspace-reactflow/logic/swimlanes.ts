import type { CanvasItem, Point2D } from '@shared/domain';
import { LATTICE_STAGE_TRACKS } from '../components/nodes/helpers';

export const SWIMLANE_ORIGIN_X = 0;
export const SWIMLANE_ORIGIN_Y = 0;
export const SWIMLANE_HEADER_HEIGHT = 44;
export const SWIMLANE_SINGLE_COL_WIDTH = 280;
export const SWIMLANE_DOUBLE_COL_WIDTH = 520;
export const SWIMLANE_GAP = 16;
export const SWIMLANE_MIN_HEIGHT = 680;
export const SWIMLANE_PADDING_X = 20;
export const SWIMLANE_PADDING_TOP = 20;
export const SWIMLANE_PADDING_BOTTOM = 120;
export const SWIMLANE_ITEM_GAP_X = 18;
export const SWIMLANE_ITEM_GAP_Y = 18;

export interface SwimlaneColumnRect {
  stage: string;
  index: number;
  num: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  columns: 1 | 2;
  itemIds: string[];
}

export interface SwimlaneFrameLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  headerHeight: number;
  gap: number;
  lanes: SwimlaneColumnRect[];
}

export function resolveItemStage(item: CanvasItem): string {
  const raw = typeof item.metadata.stage === 'string' ? item.metadata.stage.trim() : '';
  if (raw && LATTICE_STAGE_TRACKS.includes(raw)) {
    return raw;
  }
  return LATTICE_STAGE_TRACKS[0]!;
}

/**
 * True when an item is a top-level canvas card/folder that participates in
 * swimlane staging (excludes nested folder children and legacy swimlane groups).
 */
export function isSwimlaneStageableItem(
  item: CanvasItem,
  items: ReadonlyMap<string, CanvasItem>,
): boolean {
  if (item.metadata.swimlane === true) {
    return false;
  }
  if (item.parentGroupId) {
    const parent = items.get(item.parentGroupId);
    if (parent && parent.metadata.swimlane !== true) {
      return false;
    }
  }
  return true;
}

/**
 * Computes the unified canvas swimlane framework geometry.
 *
 * Lanes sit flush edge-to-edge inside a single architectural frame and share a
 * uniform height that expands smoothly to enclose all staged items.
 */
export function computeCanvasSwimlaneFrame(
  items: ReadonlyMap<string, CanvasItem>,
  columnsByStage: Readonly<Record<string, 1 | 2>> = {},
): SwimlaneFrameLayout {
  const itemIdsByStage = new Map<string, string[]>();
  for (const stage of LATTICE_STAGE_TRACKS) {
    itemIdsByStage.set(stage, []);
  }

  let maxBottom = SWIMLANE_ORIGIN_Y + SWIMLANE_MIN_HEIGHT;
  for (const item of items.values()) {
    if (!isSwimlaneStageableItem(item, items)) {
      continue;
    }
    const stage = resolveItemStage(item);
    itemIdsByStage.get(stage)?.push(item.id);
    const itemBottom = item.position.y + item.size.height + SWIMLANE_PADDING_BOTTOM;
    if (itemBottom > maxBottom) {
      maxBottom = itemBottom;
    }
  }

  const height = Math.max(SWIMLANE_MIN_HEIGHT, Math.ceil(maxBottom - SWIMLANE_ORIGIN_Y));
  const lanes: SwimlaneColumnRect[] = [];
  let cursorX = SWIMLANE_ORIGIN_X;

  for (let index = 0; index < LATTICE_STAGE_TRACKS.length; index += 1) {
    const stage = LATTICE_STAGE_TRACKS[index]!;
    const cols: 1 | 2 = columnsByStage[stage] === 2 ? 2 : 1;
    const itemIds = itemIdsByStage.get(stage) ?? [];

    let requiredWidth =
      cols === 2 ? SWIMLANE_DOUBLE_COL_WIDTH : SWIMLANE_SINGLE_COL_WIDTH;
    if (cols === 1) {
      for (const id of itemIds) {
        const item = items.get(id);
        if (item) {
          requiredWidth = Math.max(requiredWidth, item.size.width + SWIMLANE_PADDING_X * 2);
        }
      }
    } else {
      let leftMax = 0;
      let rightMax = 0;
      for (let i = 0; i < itemIds.length; i += 1) {
        const item = items.get(itemIds[i]!);
        if (!item) {
          continue;
        }
        if (i % 2 === 0) {
          leftMax = Math.max(leftMax, item.size.width);
        } else {
          rightMax = Math.max(rightMax, item.size.width);
        }
      }
      if (leftMax > 0 || rightMax > 0) {
        const colW = Math.max(leftMax, rightMax, 200);
        requiredWidth = Math.max(
          requiredWidth,
          SWIMLANE_PADDING_X * 2 + colW * 2 + SWIMLANE_ITEM_GAP_X,
        );
      }
    }

    const match = stage.match(/^(\d{2})\s+(.+)$/);
    const num = match ? match[1]! : String(index).padStart(2, '0');
    const label = match ? match[2]! : stage;

    lanes.push({
      stage,
      index,
      num,
      label,
      x: cursorX,
      y: SWIMLANE_ORIGIN_Y,
      width: requiredWidth,
      height,
      columns: cols,
      itemIds,
    });
    cursorX += requiredWidth + SWIMLANE_GAP;
  }

  return {
    x: SWIMLANE_ORIGIN_X,
    y: SWIMLANE_ORIGIN_Y,
    width: lanes.length > 0 ? cursorX - SWIMLANE_GAP - SWIMLANE_ORIGIN_X : 0,
    height,
    headerHeight: SWIMLANE_HEADER_HEIGHT,
    gap: SWIMLANE_GAP,
    lanes,
  };
}

/**
 * Computes position patches to neatly arrange top-level canvas items into
 * their corresponding swimlane columns. Never mutates or creates lane nodes.
 */
export function computeSwimlaneArrangePatches(
  items: ReadonlyMap<string, CanvasItem>,
  frame: SwimlaneFrameLayout,
): Array<{ id: string; position: Point2D }> {
  const patches: Array<{ id: string; position: Point2D }> = [];

  for (const lane of frame.lanes) {
    const laneItems = lane.itemIds
      .map((id) => items.get(id))
      .filter((item): item is CanvasItem => item !== undefined);

    let cursorY = lane.y + frame.headerHeight + SWIMLANE_PADDING_TOP;

    if (lane.columns === 2) {
      const colWidth = Math.floor(
        (lane.width - SWIMLANE_PADDING_X * 2 - SWIMLANE_ITEM_GAP_X) / 2,
      );
      for (let i = 0; i < laneItems.length; i += 2) {
        const leftItem = laneItems[i]!;
        const rightItem = laneItems[i + 1];
        patches.push({
          id: leftItem.id,
          position: { x: lane.x + SWIMLANE_PADDING_X, y: cursorY },
        });
        let rowHeight = leftItem.size.height;
        if (rightItem) {
          patches.push({
            id: rightItem.id,
            position: {
              x: lane.x + SWIMLANE_PADDING_X + colWidth + SWIMLANE_ITEM_GAP_X,
              y: cursorY,
            },
          });
          rowHeight = Math.max(rowHeight, rightItem.size.height);
        }
        cursorY += rowHeight + SWIMLANE_ITEM_GAP_Y;
      }
    } else {
      for (const item of laneItems) {
        patches.push({
          id: item.id,
          position: { x: lane.x + SWIMLANE_PADDING_X, y: cursorY },
        });
        cursorY += item.size.height + SWIMLANE_ITEM_GAP_Y;
      }
    }
  }

  return patches;
}

/** Computes the next available drop/insert position at the bottom of a lane. */
export function computeNextLaneSlot(
  lane: SwimlaneColumnRect,
  items: ReadonlyMap<string, CanvasItem>,
  headerHeight = SWIMLANE_HEADER_HEIGHT,
): Point2D {
  let maxBottom = lane.y + headerHeight + SWIMLANE_PADDING_TOP;
  for (const id of lane.itemIds) {
    const item = items.get(id);
    if (!item) {
      continue;
    }
    maxBottom = Math.max(maxBottom, item.position.y + item.size.height + SWIMLANE_ITEM_GAP_Y);
  }
  return {
    x: lane.x + SWIMLANE_PADDING_X,
    y: maxBottom,
  };
}

/** Hit-tests which swimlane column contains `point` (by X band within the frame). */
export function findSwimlaneAtPoint(
  point: Point2D,
  frame: SwimlaneFrameLayout,
): SwimlaneColumnRect | null {
  if (point.y < frame.y) {
    return null;
  }
  for (const lane of frame.lanes) {
    if (point.x >= lane.x && point.x < lane.x + lane.width) {
      return lane;
    }
  }
  return null;
}

/** Returns column X snap coordinates for `trackConstraint` magnetic snapping. */
export function getSwimlaneSnapXs(frame: SwimlaneFrameLayout): number[] {
  const xs: number[] = [];
  for (const lane of frame.lanes) {
    xs.push(lane.x + SWIMLANE_PADDING_X);
    if (lane.columns === 2) {
      const colWidth = Math.floor(
        (lane.width - SWIMLANE_PADDING_X * 2 - SWIMLANE_ITEM_GAP_X) / 2,
      );
      xs.push(lane.x + SWIMLANE_PADDING_X + colWidth + SWIMLANE_ITEM_GAP_X);
    }
  }
  return xs;
}
