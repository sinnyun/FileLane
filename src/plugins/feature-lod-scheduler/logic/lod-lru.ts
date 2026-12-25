import { LRUCache } from 'lru-cache';
import type { LODLevel } from '@shared/domain';
import type { LodCacheEntry, LodEvictHandler } from '../types';

export const DEFAULT_LOD_LRU_MAX = 1200;

export class LodLruPool {
  private readonly cache: LRUCache<string, LodCacheEntry>;
  readonly maxEntries: number;

  constructor(maxEntries = DEFAULT_LOD_LRU_MAX, onEvict?: LodEvictHandler) {
    this.maxEntries = maxEntries;
    this.cache = new LRUCache<string, LodCacheEntry>({
      max: maxEntries,
      dispose: (value, _key, reason) => {
        if (reason === 'evict' && onEvict) {
          onEvict(value.id, value.lod);
        }
      },
    });
  }

  record(id: string, lod: LODLevel, url: string): void {
    if (lod === 'lod0') {
      this.cache.delete(id);
      return;
    }
    this.cache.set(id, {
      id,
      lod,
      url,
      updatedAt: Date.now(),
    });
  }

  get(id: string): LodCacheEntry | undefined {
    return this.cache.get(id);
  }

  remove(id: string): void {
    this.cache.delete(id);
  }

  size(): number {
    return this.cache.size;
  }

  clear(): void {
    this.cache.clear();
  }
}
