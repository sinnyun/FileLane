import type { CSSProperties } from 'react';
import type { LodSchedulerStats } from '../types';

export interface LodStatusBadgeProps {
  stats: LodSchedulerStats;
}

const badgeStyle: CSSProperties = {
  position: 'absolute',
  bottom: 12,
  left: 12,
  zIndex: 20,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  padding: '4px 10px',
  borderRadius: 999,
  border: '1px solid #2b2f3a',
  background: 'rgba(18, 20, 26, 0.86)',
  color: '#cbd5e1',
  fontSize: 11,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  pointerEvents: 'none',
  userSelect: 'none',
};

const sepStyle: CSSProperties = {
  color: '#4b5563',
};

export function LodStatusBadge({ stats }: LodStatusBadgeProps) {
  return (
    <div style={badgeStyle} data-testid="lod-status-badge">
      <span>
        LOD {stats.cacheSize}/{stats.maxCacheEntries}
      </span>
      <span style={sepStyle}>|</span>
      <span>GEN {stats.generation}</span>
      <span style={sepStyle}>|</span>
      <span>{stats.lastTargetLod.toUpperCase()}</span>
    </div>
  );
}
