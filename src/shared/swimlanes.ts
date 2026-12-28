import type { CanvasItem, Point2D } from '@shared/domain';
import { LATTICE_STAGE_TRACKS } from './stages';

export const SWIMLANE_ORIGIN_X = 0;
export const SWIMLANE_ORIGIN_Y = 0;
export const SWIMLANE_HEADER_HEIGHT = 34;
export const SWIMLANE_SINGLE_COL_WIDTH = 280;
export const SWIMLANE_DOUBLE_COL_WIDTH = 520;
export const SWIMLANE_GAP = 36;
export const SWIMLANE_MIN_HEIGHT = 200;
export const SWIMLANE_PADDING_X = 20;
export const SWIMLANE_PADDING_TOP = 64;
export const SWIMLANE_PADDING_BOTTOM = 20;
export const SWIMLANE_ITEM_GAP_X = 18;
export const SWIMLANE_ITEM_GAP_Y = 34;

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
 * Measure cards relative to their previous column, then pack the resulting
 * widths from left to right. All headers share the highest required top.
 */
export function computeCanvasSwimlaneFrame(
  items: ReadonlyMap<string, CanvasItem>,
  columnsByStage: Readonly<Record<string, 1 | 2>> = {},
  origins: 'arrange' | readonly number[] = [],
): SwimlaneFrameLayout {
  const itemIdsByStage = new Map<string, string[]>();
  for (const stage of LATTICE_STAGE_TRACKS) {
    itemIdsByStage.set(stage, []);
  }

  let y = SWIMLANE_ORIGIN_Y;
  for (const item of items.values()) {
    if (!isSwimlaneStageableItem(item, items)) {
      continue;
    }
    const stage = resolveItemStage(item);
    itemIdsByStage.get(stage)?.push(item.id);
    if (origins !== 'arrange') {
      y = Math.min(y, item.position.y - SWIMLANE_HEADER_HEIGHT - SWIMLANE_PADDING_TOP);
    }
  }

  const lanes: SwimlaneColumnRect[] = [];
  let cursorX = SWIMLANE_ORIGIN_X;

  for (let index = 0; index < LATTICE_STAGE_TRACKS.length; index += 1) {
    const stage = LATTICE_STAGE_TRACKS[index]!;
    const cols: 1 | 2 = columnsByStage[stage] === 2 ? 2 : 1;
    const itemIds = itemIdsByStage.get(stage) ?? [];

    const originX = origins === 'arrange' ? cursorX : origins[index] ?? cursorX;
    const minWidth = cols === 2 ? SWIMLANE_DOUBLE_COL_WIDTH : SWIMLANE_SINGLE_COL_WIDTH;
    let x = cursorX;
    let width = minWidth;
    let bottom = y + SWIMLANE_MIN_HEIGHT;
    for (const id of itemIds) {
      const { position, size } = items.get(id)!;
      width = Math.max(
        width,
        SWIMLANE_PADDING_X * 2 + size.width * cols + (cols - 1) * SWIMLANE_ITEM_GAP_X,
      );
      if (origins === 'arrange') continue;
      if (index === 0) x = Math.min(x, position.x - SWIMLANE_PADDING_X);
      const offset = position.x - originX;
      width = Math.max(width, offset + size.width + SWIMLANE_PADDING_X);
      bottom = Math.max(bottom, position.y + size.height + SWIMLANE_PADDING_BOTTOM);
    }

    const match = stage.match(/^(\d{2})\s+(.+)$/);
    const num = match ? match[1]! : String(index).padStart(2, '0');
    const label = match ? match[2]! : stage;

    lanes.push({
      stage,
      index,
      num,
      label,
      x,
      y,
      width: width + cursorX - x,
      height: bottom - y,
      columns: cols,
      itemIds,
    });
    cursorX += width + SWIMLANE_GAP;
  }

  const x = lanes[0]!.x;
  return {
    x,
    y,
    width: cursorX - SWIMLANE_GAP - x,
    height: Math.max(...lanes.map((lane) => lane.y + lane.height)) - y,
    headerHeight: SWIMLANE_HEADER_HEIGHT,
    gap: SWIMLANE_GAP,
    lanes,
  };
}

/** Move downstream cards with their regions without re-sorting the contents. */
export function computeSwimlaneReflow(
  previous: ReadonlyMap<string, CanvasItem>,
  items: ReadonlyMap<string, CanvasItem>,
  columns: Readonly<Record<string, 1 | 2>>,
): Map<string, Point2D> {
  const before = computeCanvasSwimlaneFrame(previous, columns);
  const origins = before.lanes.map((lane) => lane.x);
  origins[0] = SWIMLANE_ORIGIN_X;
  const frame = computeCanvasSwimlaneFrame(items, columns, origins);
  const moves = new Map<string, Point2D>();
  for (const lane of frame.lanes) {
    if (lane.index === 0) continue;
    const dx = lane.x - origins[lane.index]!;
    for (const id of lane.itemIds) {
      const position = items.get(id)!.position;
      const x = Math.max(lane.x + SWIMLANE_PADDING_X, position.x + dx);
      if (Math.abs(x - position.x) > 0.001) moves.set(id, { x, y: position.y });
    }
  }
  return moves;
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
      const colWidth = Math.floor((lane.width - SWIMLANE_PADDING_X * 2 - SWIMLANE_ITEM_GAP_X) / 2);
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

/** Only the column being switched needs to be tiled again. */
export function computeLaneColumnPatches(
  items: ReadonlyMap<string, CanvasItem>,
  frame: SwimlaneFrameLayout,
  stage: string,
  columns: 1 | 2,
): Array<{ id: string; position: Point2D }> {
  const lane = frame.lanes.find((candidate) => candidate.stage === stage);
  if (!lane || lane.columns === columns) return [];
  const plan = computeCanvasSwimlaneFrame(items, { [stage]: columns }, 'arrange');
  const width = plan.lanes[lane.index]!.width;
  const patches = computeSwimlaneArrangePatches(items, {
    ...frame,
    lanes: [{ ...lane, width, columns }],
  });
  const dx = width - lane.width;
  if (dx) {
    for (const next of frame.lanes.slice(lane.index + 1)) {
      for (const id of next.itemIds) {
        const { x, y } = items.get(id)!.position;
        patches.push({ id, position: { x: x + dx, y } });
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

/** Only the visible body accepts drops, including when a lane has shrunk. */
export function findSwimlaneAtPoint(
  point: Point2D,
  frame: SwimlaneFrameLayout,
): SwimlaneColumnRect | null {
  for (const lane of frame.lanes) {
    if (
      point.x >= lane.x && point.x < lane.x + lane.width &&
      point.y >= lane.y + frame.headerHeight && point.y < lane.y + lane.height
    ) {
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
      const colWidth = Math.floor((lane.width - SWIMLANE_PADDING_X * 2 - SWIMLANE_ITEM_GAP_X) / 2);
      xs.push(lane.x + SWIMLANE_PADDING_X + colWidth + SWIMLANE_ITEM_GAP_X);
    }
  }
  return xs;
}
