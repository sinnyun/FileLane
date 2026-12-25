export type LineageNodeRole =
  'selected' | 'source' | 'ancestor' | 'target' | 'descendant' | 'dimmed';
export type LineageRelationRole = 'upstream' | 'downstream' | 'dimmed';

export interface LineageNodeHighlight {
  id: string;
  role: string;
  opacity: number;
}

export interface LineageRelationHighlight {
  id: string;
  role: LineageRelationRole;
}

export interface LineagePayloadLike {
  selectedIds: string[];
  ancestorIds: string[];
  descendantIds: string[];
  upstreamRelationIds: string[];
  downstreamRelationIds: string[];
  nodes: LineageNodeHighlight[];
  relations: LineageRelationHighlight[];
}

export interface LineageNodeStyle {
  role: LineageNodeRole;
  opacity: number;
}

export interface LineageRelationStyle {
  role: LineageRelationRole;
}

export interface LineageView {
  active: boolean;
  nodes: Map<string, LineageNodeStyle>;
  relations: Map<string, LineageRelationStyle>;
}

export const EMPTY_LINEAGE_VIEW: LineageView = {
  active: false,
  nodes: new Map(),
  relations: new Map(),
};

const KNOWN_NODE_ROLES: ReadonlySet<string> = new Set<LineageNodeRole>([
  'selected',
  'source',
  'ancestor',
  'target',
  'descendant',
  'dimmed',
]);

const KNOWN_RELATION_ROLES: ReadonlySet<string> = new Set<LineageRelationRole>([
  'upstream',
  'downstream',
  'dimmed',
]);

function normalizeNodeRole(role: string): LineageNodeRole {
  return KNOWN_NODE_ROLES.has(role) ? (role as LineageNodeRole) : 'dimmed';
}

function normalizeRelationRole(role: string): LineageRelationRole {
  return KNOWN_RELATION_ROLES.has(role) ? (role as LineageRelationRole) : 'dimmed';
}

/**
 * Converts a `lineage:changed` payload into renderer-friendly style maps.
 * An inactive payload (`selectedIds.length === 0`) yields empty maps so
 * dimming is cleared.
 */
export function buildLineageView(payload: LineagePayloadLike | null | undefined): LineageView {
  if (!payload || payload.selectedIds.length === 0) {
    return EMPTY_LINEAGE_VIEW;
  }
  const nodes = new Map<string, LineageNodeStyle>();
  for (const entry of payload.nodes) {
    const role = normalizeNodeRole(entry.role);
    const opacity =
      typeof entry.opacity === 'number' && Number.isFinite(entry.opacity) ? entry.opacity : 1;
    nodes.set(entry.id, { role, opacity });
  }
  const relations = new Map<string, LineageRelationStyle>();
  for (const entry of payload.relations) {
    relations.set(entry.id, { role: normalizeRelationRole(entry.role) });
  }
  return { active: true, nodes, relations };
}

export const LINEAGE_NODE_DIM_OPACITY = 0.25;
export const LINEAGE_RELATION_DIM_OPACITY = 0.15;

/** Opacity applied to a node under the active lineage view. */
export function lineageNodeOpacity(view: LineageView, nodeId: string): number {
  if (!view.active) {
    return 1;
  }
  const entry = view.nodes.get(nodeId);
  if (!entry) {
    return 1;
  }
  return entry.role === 'dimmed' ? LINEAGE_NODE_DIM_OPACITY : entry.opacity;
}

/** Role class suffix for a node under the active lineage view. */
export function lineageNodeRole(view: LineageView, nodeId: string): LineageNodeRole | null {
  if (!view.active) {
    return null;
  }
  return view.nodes.get(nodeId)?.role ?? null;
}

/** Opacity applied to an edge under the active lineage view. */
export function lineageRelationOpacity(view: LineageView, relationId: string): number {
  if (!view.active) {
    return 1;
  }
  const entry = view.relations.get(relationId);
  if (!entry) {
    // Any relation not part of the highlighted lineage is dimmed.
    return LINEAGE_RELATION_DIM_OPACITY;
  }
  return entry.role === 'dimmed' ? LINEAGE_RELATION_DIM_OPACITY : 1;
}
