import RBush from 'rbush';
import type { CanvasItem, ViewportBounds } from '@shared/domain';
import type { SpatialEntry } from '../types';

function toSpatialEntry(item: CanvasItem): SpatialEntry {
  return {
    id: item.id,
    parentGroupId: item.parentGroupId,
    minX: item.position.x,
    minY: item.position.y,
    maxX: item.position.x + Math.max(0, item.size.width),
    maxY: item.position.y + Math.max(0, item.size.height),
  };
}

export class SpatialRTree {
  private readonly tree: RBush<SpatialEntry>;
  private readonly entries: Map<string, SpatialEntry> = new Map();

  constructor(maxEntries = 16) {
    this.tree = new RBush<SpatialEntry>(maxEntries);
  }

  syncFromItems(items: ReadonlyMap<string, CanvasItem>): void {
    this.tree.clear();
    this.entries.clear();

    const batch: SpatialEntry[] = [];
    for (const item of items.values()) {
      const entry = toSpatialEntry(item);
      this.entries.set(item.id, entry);
      batch.push(entry);
    }

    if (batch.length > 0) {
      this.tree.load(batch);
    }
  }

  upsert(item: CanvasItem): boolean {
    const existing = this.entries.get(item.id);
    const next = toSpatialEntry(item);
    if (
      existing &&
      existing.minX === next.minX &&
      existing.minY === next.minY &&
      existing.maxX === next.maxX &&
      existing.maxY === next.maxY &&
      existing.parentGroupId === next.parentGroupId
    )
      return false;
    if (existing) {
      this.tree.remove(existing);
    }
    this.entries.set(item.id, next);
    this.tree.insert(next);
    return true;
  }

  remove(id: string): void {
    const existing = this.entries.get(id);
    if (!existing) {
      return;
    }
    this.tree.remove(existing);
    this.entries.delete(id);
  }

  clear(): void {
    this.tree.clear();
    this.entries.clear();
  }

  size(): number {
    return this.entries.size;
  }

  queryBounds(bounds: ViewportBounds): string[] {
    const hits = this.tree.search({
      minX: bounds.minX,
      minY: bounds.minY,
      maxX: bounds.maxX,
      maxY: bounds.maxY,
    });
    return hits.map((entry) => entry.id);
  }
}
