import type { CanvasRelation } from '@shared/domain';
import type { FolderContainerServiceLike } from './services';

export interface CollapsedRenderInfo {
  /** Number of descendants hidden behind this collapsed container. */
  hiddenCount: number;
  /** Union bounds of the container and its hidden descendants. */
  bounds: { x: number; y: number; width: number; height: number };
}

export interface VisibleGraph {
  /** True when at least one container is collapsed (proxied relations in use). */
  active: boolean;
  /** Ids of items hidden behind collapsed containers. */
  hiddenIds: ReadonlySet<string>;
  /**
   * Relations to render. When containers are collapsed, cross-boundary
   * relations are redirected to the collapsed container (display only — core
   * relations are never mutated); fully internal relations are dropped.
   */
  relations: CanvasRelation[];
  /** Collapsed containers that are themselves visible. */
  collapsed: Map<string, CollapsedRenderInfo>;
}

const EMPTY_HIDDEN: ReadonlySet<string> = new Set();

/**
 * Pure visibility resolver for collapsible folder containers.
 *
 * Works with no service (nothing collapsed), and tolerates a service whose
 * implementation throws (mode falls back to "nothing collapsed").
 */
export function computeVisibleGraph(
  service:
    | Pick<
        FolderContainerServiceLike,
        'getHiddenIds' | 'getProxiedRelations' | 'getCollapsedIds' | 'getCollapsedInfo'
      >
    | undefined
    | null,
): VisibleGraph {
  const inactive: VisibleGraph = {
    active: false,
    hiddenIds: EMPTY_HIDDEN,
    relations: [],
    collapsed: new Map(),
  };
  if (!service) {
    return inactive;
  }
  try {
    const collapsedIds = service.getCollapsedIds();
    if (collapsedIds.length === 0) {
      return inactive;
    }
    const hiddenIds = new Set(service.getHiddenIds());
    const collapsed = new Map<string, CollapsedRenderInfo>();
    for (const [id, info] of service.getCollapsedInfo()) {
      if (hiddenIds.has(id)) {
        // A collapsed container nested inside another collapsed container is
        // hidden itself; don't surface it as a visible collapsed card.
        continue;
      }
      collapsed.set(id, { hiddenCount: info.hiddenCount, bounds: info.bounds });
    }
    const relations: CanvasRelation[] = [];
    for (const proxied of service.getProxiedRelations()) {
      const next: CanvasRelation = {
        ...proxied.original,
        id: proxied.id,
        sourceId: proxied.sourceId,
        targetId: proxied.targetId,
        kind: proxied.kind,
        label: proxied.label,
      };
      // A redirected endpoint points at the collapsed container, which has no
      // field-level port — drop the handle id on the proxied side only so the
      // edge still resolves to the container's default handle.
      if (proxied.sourceProxied) {
        delete next.sourceHandle;
      }
      if (proxied.targetProxied) {
        delete next.targetHandle;
      }
      relations.push(next);
    }
    return { active: true, hiddenIds, relations, collapsed };
  } catch {
    return inactive;
  }
}

function sameRelation(a: CanvasRelation, b: CanvasRelation): boolean {
  return (
    a.id === b.id &&
    a.sourceId === b.sourceId &&
    a.targetId === b.targetId &&
    a.kind === b.kind &&
    a.label === b.label &&
    (a.sourceHandle ?? null) === (b.sourceHandle ?? null) &&
    (a.targetHandle ?? null) === (b.targetHandle ?? null)
  );
}

/** Cheap structural equality so unchanged visibility avoids re-renders. */
export function visibleGraphsEqual(a: VisibleGraph, b: VisibleGraph): boolean {
  if (a === b) {
    return true;
  }
  if (a.active !== b.active) {
    return false;
  }
  if (a.hiddenIds.size !== b.hiddenIds.size || a.relations.length !== b.relations.length) {
    return false;
  }
  if (a.collapsed.size !== b.collapsed.size) {
    return false;
  }
  for (const id of a.hiddenIds) {
    if (!b.hiddenIds.has(id)) {
      return false;
    }
  }
  for (let i = 0; i < a.relations.length; i += 1) {
    const left = a.relations[i];
    const right = b.relations[i];
    if (!left || !right || !sameRelation(left, right)) {
      return false;
    }
  }
  for (const [id, info] of a.collapsed) {
    const other = b.collapsed.get(id);
    if (!other || other.hiddenCount !== info.hiddenCount) {
      return false;
    }
  }
  return true;
}
