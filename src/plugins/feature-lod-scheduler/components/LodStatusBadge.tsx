import { LayersIcon } from '@shared/icons';
import { showDevMetrics } from '@core/shell/projectSettings';
import type { LodSchedulerStats } from '../types';

export interface LodStatusBadgeProps {
  stats: LodSchedulerStats;
}

export function LodStatusBadge({ stats }: LodStatusBadgeProps) {
  const [showMetrics] = showDevMetrics.useValue();
  if (!showMetrics || (stats.indexedCount === 0 && stats.cacheSize === 0)) {
    return null;
  }
  return (
    <div
      data-testid="lod-status-badge"
      className="pointer-events-none absolute left-14 z-20 inline-flex select-none items-center gap-2 rounded-full border border-border bg-card/90 px-2.5 py-1 font-mono text-[11px] text-foreground shadow-sm backdrop-blur-sm"
      style={{ bottom: 'calc(14px + var(--fl-bottom-panel-inset, 0px))' }}
    >
      <LayersIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
      <span>
        LOD {stats.cacheSize}/{stats.maxCacheEntries}
      </span>
      <span className="text-muted-foreground">|</span>
      <span>GEN {stats.generation}</span>
      <span className="text-muted-foreground">|</span>
      <span>{stats.lastTargetLod.toUpperCase()}</span>
    </div>
  );
}
