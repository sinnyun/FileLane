import type { CanvasItem, CanvasRelation, Point2D, Size2D } from '@shared/domain';

export interface RectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A relation whose hidden endpoint was redirected to a collapsed container. */
export interface ProxiedRelation {
  id: string;
  sourceId: string;
  targetId: string;
  kind: CanvasRelation['kind'];
  label: string | null;
  /** True when the source endpoint was hidden and proxied to a collapsed container. */
  sourceProxied: boolean;
  /** True when the target endpoint was hidden and proxied to a collapsed container. */
  targetProxied: boolean;
  original: CanvasRelation;
}

export interface CollapsedContainerInfo {
  id: string;
  /** Number of hidden direct + transitive descendants. */
  hiddenCount: number;
  /** Bounding box covering the container and all its descendants. */
  bounds: RectBounds;
}

/** Service exposed to the renderer through `ctx.get('folderContainer')`. */
export interface FolderContainerApi {
  /** True when the container item's metadata marks it collapsed. */
  isCollapsed(itemId: string): boolean;
  /** All currently collapsed container item ids. */
  getCollapsedIds(): string[];
  /** Ids of items hidden because an ancestor container is collapsed. */
  getHiddenIds(): Set<string>;
  /**
   * Relations with endpoints inside collapsed containers redirected to the
   * collapsed container itself. Non-proxied relations are preserved as-is.
   */
  getProxiedRelations(): ProxiedRelation[];
  /** Bounds + hidden count for every collapsed container. */
  getCollapsedInfo(): Map<string, CollapsedContainerInfo>;
  /** Toggle collapse metadata on a container item (undoable single patch). */
  toggle(itemId: string): boolean;
  setCollapsed(itemId: string, collapsed: boolean): boolean;
  /** The collapsed ancestor a point falls inside, if any. */
  findCollapsedAt(point: Point2D): string | null;
  /** Compute smart tier dimensions for a directory item count. */
  getDirectorySizeForCount(count: number): Size2D;
  /** Clamp directory card size within min/max bounds. */
  clampDirectorySize(size: Size2D): Size2D;
  /** Read sizePolicy metadata ('preserve' | 'auto' | 'manual'). */
  readDirectorySizePolicy(metadata: Record<string, unknown> | undefined): 'preserve' | 'auto' | 'manual';
  /** Compute non-overlapping position patches when a container resizes. */
  computeCollisionAvoidancePatches(
    items: ReadonlyMap<string, CanvasItem>,
    resizedId: string,
    resizedPos: Point2D,
    resizedSize: Size2D,
    gap?: number,
  ): Array<{ id: string } & Partial<CanvasItem>>;
}

export interface FolderContainerChangePayload {
  collapsedIds: string[];
  changedId: string | null;
}

export type { CanvasItem, CanvasRelation };
