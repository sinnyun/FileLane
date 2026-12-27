import type { LODLevel } from '@shared/domain';

export interface SpatialEntry {
  parentGroupId?: string | null;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
}

export interface LodCacheEntry {
  id: string;
  lod: LODLevel;
  url: string;
  updatedAt: number;
}

export interface LodSchedulerConfig {
  maxCacheEntries: number;
  viewportThrottleMs: number;
}

export interface LodSchedulerStats {
  cacheSize: number;
  maxCacheEntries: number;
  generation: number;
  indexedCount: number;
  lastVisibleCount: number;
  lastTargetLod: LODLevel;
}

export type LodEvictHandler = (id: string, lod: LODLevel) => void;
