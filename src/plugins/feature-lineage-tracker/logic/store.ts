import type { Context } from 'cordis';
import { selectionHighlight } from '@core/services/selectionHighlightPreference';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import type { LineageHighlightItem, LineageState } from '../types';
import {
  EMPTY_LINEAGE_STATE,
  computeLineageState,
  getNodeOpacity,
} from './lineage';

interface TrackerRecord {
  state: LineageState;
  revision: number;
}

const trackerByContext = new WeakMap<Context, TrackerRecord>();

function resolveContextKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

export function getLineageRecord(ctx: Context): TrackerRecord | undefined {
  return trackerByContext.get(resolveContextKey(ctx));
}

export function getLineageState(ctx: Context): LineageState {
  return getLineageRecord(ctx)?.state ?? EMPTY_LINEAGE_STATE;
}

export function getLineageRevision(ctx: Context): number {
  return getLineageRecord(ctx)?.revision ?? 0;
}

export function setLineageRecord(ctx: Context, record: TrackerRecord): void {
  trackerByContext.set(resolveContextKey(ctx), record);
}

export function disposeLineageRecord(ctx: Context): void {
  trackerByContext.delete(resolveContextKey(ctx));
}

export interface LineageRecomputeInput {
  items: ReadonlyMap<string, CanvasItem>;
  relations: ReadonlyMap<string, CanvasRelation>;
  selection: ReadonlySet<string>;
}

/**
 * Recomputes lineage from the current canvas state, stores it for renderers
 * (via `ctx.get('lineage')` / `lineage:changed`) and returns the new state.
 */
export function recomputeLineage(ctx: Context): LineageState {
  const canvasState = ctx.canvasState.getState();
  const key = resolveContextKey(ctx);
  const previous = trackerByContext.get(key);

  // Fast-path: when nothing is selected and lineage was already inactive, skip
  // recomputation and avoid emitting redundant `lineage:changed` rebuilds.
  if ((!selectionHighlight.value || canvasState.selection.size === 0) && previous && !previous.state.active) {
    return previous.state;
  }

  const next = selectionHighlight.value ? computeLineageState(
    canvasState.items,
    canvasState.relations,
    Array.from(canvasState.selection),
  ) : EMPTY_LINEAGE_STATE;
  if (previous && !previous.state.active && !next.active) {
    return previous.state;
  }
  const nextRecord: TrackerRecord = {
    state: next,
    revision: (previous?.revision ?? 0) + 1,
  };
  trackerByContext.set(key, nextRecord);
  const nodes: LineageHighlightItem[] = [];
  const relations: Array<{ id: string; role: 'upstream' | 'downstream' | 'dimmed' }> = [];
  if (next.active) {
    for (const [id, role] of next.nodeRoles) {
      nodes.push({ id, role, opacity: getNodeOpacity(role) });
    }
    for (const [id, role] of next.relationRoles) {
      relations.push({ id, role });
    }
  }
  ctx.emit('lineage:changed', {
    selectedIds: next.selectedIds,
    ancestorIds: next.ancestorIds,
    descendantIds: next.descendantIds,
    upstreamRelationIds: next.upstreamRelationIds,
    downstreamRelationIds: next.downstreamRelationIds,
    nodes,
    relations,
  });
  return next;
}

export type { Context };
