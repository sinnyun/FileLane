import { useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { getLineageState } from '../logic/store';

export interface LineageOverlayProps {
  ctx: Context;
}

/**
 * Compact canvas overlay rendering the current lineage summary:
 * selected / upstream / downstream counts. Node/edge dimming itself is
 * rendered by the workspace plugin via the `lineage:changed` event.
 */
export function LineageOverlay({ ctx }: LineageOverlayProps) {
  const lineage = useSyncExternalStore(
    (onStoreChange) => {
      const off = ctx.on('lineage:changed', onStoreChange);
      return () => {
        off();
      };
    },
    () => getLineageState(ctx),
    () => getLineageState(ctx),
  );

  if (!lineage.active || lineage.selectedIds.length === 0) {
    return null;
  }

  return (
    <div
      data-testid="lineage-overlay"
      className="pointer-events-none absolute top-3 left-1/2 z-25 flex -translate-x-1/2 select-none items-center gap-2.5 rounded-full border border-purple-400/45 bg-card/95 px-3 py-1 font-mono text-[11px] text-foreground shadow-lg backdrop-blur-sm"
    >
      <span className="font-bold text-purple-400">LINEAGE</span>
      <span>Selected {lineage.selectedIds.length}</span>
      <span className="text-muted-foreground">|</span>
      <span>Upstream {lineage.ancestorIds.length}</span>
      <span className="text-muted-foreground">|</span>
      <span>Downstream {lineage.descendantIds.length}</span>
    </div>
  );
}
