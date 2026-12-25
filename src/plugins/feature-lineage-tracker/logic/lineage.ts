import type { CanvasItem, CanvasRelation } from '@shared/domain';
import type { LineageNodeRole, LineageState } from '../types';

const MAX_TRAVERSAL_NODES = 5000;

export const EMPTY_LINEAGE_STATE: LineageState = {
  active: false,
  selectedIds: [],
  ancestorIds: [],
  descendantIds: [],
  upstreamRelationIds: [],
  downstreamRelationIds: [],
  highlightNodeIds: [],
  nodeRoles: new Map(),
  relationRoles: new Map(),
};

export function emptyLineageState(): LineageState {
  return {
    active: false,
    selectedIds: [],
    ancestorIds: [],
    descendantIds: [],
    upstreamRelationIds: [],
    downstreamRelationIds: [],
    highlightNodeIds: [],
    nodeRoles: new Map(),
    relationRoles: new Map(),
  };
}

/**
 * Walks relations backwards from the seeds to collect every transitive
 * upstream item. Handles cycles via a visited set.
 */
export function collectAncestors(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  seedIds: readonly string[],
): { nodeIds: string[]; relationIds: string[] } {
  const incoming = new Map<string, CanvasRelation[]>();
  for (const relation of relations.values()) {
    const list = incoming.get(relation.targetId);
    if (list) {
      list.push(relation);
    } else {
      incoming.set(relation.targetId, [relation]);
    }
  }

  const visited = new Set<string>(seedIds);
  const relationIds = new Set<string>();
  const nodeIds: string[] = [];
  const queue = [...seedIds];
  let guard = 0;

  while (queue.length > 0 && guard < MAX_TRAVERSAL_NODES) {
    guard += 1;
    const current = queue.shift();
    if (!current) {
      continue;
    }
    for (const relation of incoming.get(current) ?? []) {
      if (!items.has(relation.sourceId)) {
        continue;
      }
      relationIds.add(relation.id);
      if (!visited.has(relation.sourceId)) {
        visited.add(relation.sourceId);
        nodeIds.push(relation.sourceId);
        queue.push(relation.sourceId);
      }
    }
  }

  return { nodeIds, relationIds: Array.from(relationIds) };
}

/**
 * Walks relations forwards from the seeds to collect every transitive
 * downstream item. Handles cycles via a visited set.
 */
export function collectDescendants(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  seedIds: readonly string[],
): { nodeIds: string[]; relationIds: string[] } {
  const outgoing = new Map<string, CanvasRelation[]>();
  for (const relation of relations.values()) {
    const list = outgoing.get(relation.sourceId);
    if (list) {
      list.push(relation);
    } else {
      outgoing.set(relation.sourceId, [relation]);
    }
  }

  const visited = new Set<string>(seedIds);
  const relationIds = new Set<string>();
  const nodeIds: string[] = [];
  const queue = [...seedIds];
  let guard = 0;

  while (queue.length > 0 && guard < MAX_TRAVERSAL_NODES) {
    guard += 1;
    const current = queue.shift();
    if (!current) {
      continue;
    }
    for (const relation of outgoing.get(current) ?? []) {
      if (!items.has(relation.targetId)) {
        continue;
      }
      relationIds.add(relation.id);
      if (!visited.has(relation.targetId)) {
        visited.add(relation.targetId);
        nodeIds.push(relation.targetId);
        queue.push(relation.targetId);
      }
    }
  }

  return { nodeIds, relationIds: Array.from(relationIds) };
}

/**
 * Computes the full lineage highlight state for a selection. Pure and
 * deterministic so the renderer never has to traverse the graph itself.
 */
export function computeLineageState(
  items: ReadonlyMap<string, CanvasItem>,
  relations: ReadonlyMap<string, CanvasRelation>,
  selectedIds: readonly string[],
): LineageState {
  const seeds = selectedIds.filter((id) => items.has(id));
  if (seeds.length === 0) {
    return emptyLineageState();
  }

  const ancestors = collectAncestors(items, relations, seeds);
  const descendants = collectDescendants(items, relations, seeds);
  const selectedSet = new Set(seeds);
  const ancestorSet = new Set(ancestors.nodeIds.filter((id) => !selectedSet.has(id)));
  const targetSet = new Set(descendants.nodeIds.filter((id) => !selectedSet.has(id)));

  // A node reachable both upstream and downstream (diamond) is highlighted as
  // part of the chain; we prefer the ancestor/target role over dimmed.
  const highlightNodeIds = new Set<string>([...selectedSet, ...ancestorSet, ...targetSet]);

  const nodeRoles = new Map<string, LineageNodeRole>();
  for (const id of items.keys()) {
    if (selectedSet.has(id)) {
      nodeRoles.set(id, 'selected');
    } else if (ancestorSet.has(id)) {
      nodeRoles.set(id, 'source');
    } else if (targetSet.has(id)) {
      nodeRoles.set(id, 'target');
    } else {
      nodeRoles.set(id, 'dimmed');
    }
  }

  const upstreamRelationIds = new Set(ancestors.relationIds);
  const downstreamRelationIds = new Set(descendants.relationIds);
  const relationRoles = new Map<string, 'upstream' | 'downstream' | 'dimmed'>();
  for (const relation of relations.values()) {
    if (upstreamRelationIds.has(relation.id)) {
      relationRoles.set(relation.id, 'upstream');
    } else if (downstreamRelationIds.has(relation.id)) {
      relationRoles.set(relation.id, 'downstream');
    } else {
      relationRoles.set(relation.id, 'dimmed');
    }
  }

  return {
    active: true,
    selectedIds: seeds,
    ancestorIds: Array.from(ancestorSet),
    descendantIds: Array.from(targetSet),
    upstreamRelationIds: Array.from(upstreamRelationIds),
    downstreamRelationIds: Array.from(downstreamRelationIds),
    highlightNodeIds: Array.from(highlightNodeIds),
    nodeRoles,
    relationRoles,
  };
}

/**
 * Convenience predicates used by card/dim styling.
 */
export function getNodeOpacity(role: LineageNodeRole | undefined): number {
  if (!role || role === 'dimmed') {
    return 0.25;
  }
  return 1;
}

export function getRelationOpacity(role: 'upstream' | 'downstream' | 'dimmed' | undefined): number {
  if (!role || role === 'dimmed') {
    return 0.15;
  }
  return 1;
}
