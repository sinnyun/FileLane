import { FlowStore } from '@realflow/core';
import type { Context } from 'cordis';
import type {
  ConnectionCandidate,
  ConnectionValidationSnapshot,
  ConnectionValidator,
} from '@core/services/state.service';
import type {
  CanvasItem,
  CanvasItemKind,
  CanvasRelation,
  CanvasRelationKind,
} from '@shared/domain';
import type { PortDescriptor, PortKindMeta, ValidationResult } from '../types';
import { unwrapService } from './services';

/**
 * Port data-type tag associated with each relation kind, mirroring RealFlow's
 * `HandleInfo.dataType` vocabulary for typed connections.
 */
export const RELATION_PORT_TYPES: Record<CanvasRelationKind, string> = {
  link: 'any',
  reference: 'reference',
  contains: 'container',
  derived: 'derivative',
};

/** Own port data-type tag for each CanvasItem kind. */
export const ITEM_PORT_TYPES: Record<CanvasItemKind, string> = {
  image: 'image',
  file: 'file',
  note: 'note',
  folder: 'container',
  group: 'container',
  archive: 'container',
};

/** Display metadata (label + color) used to render typed ports on node cards. */
export const PORT_KIND_META: Record<CanvasItemKind, PortKindMeta> = {
  image: { label: 'Image', color: '#38bdf8' },
  file: { label: 'File', color: '#a78bfa' },
  note: { label: 'Note', color: '#fbbf24' },
  folder: { label: 'Folder', color: '#34d399' },
  group: { label: 'Group', color: '#22d3ee' },
  archive: { label: 'Archive', color: '#f472b6' },
};

/** Human-readable rule summary per relation kind (for tooltips / legends). */
export const RELATION_RULES: Record<CanvasRelationKind, string> = {
  link: 'Connects any two different items.',
  reference: 'Starts from a note or file.',
  contains: 'Starts from a folder, group or archive.',
  derived: 'Connects image or file items (version / derivative chain).',
};

export const CONNECTION_REJECTION_REASONS = {
  selfLoop: 'self loop',
  missingNode: 'missing node',
  duplicate: 'duplicate relation',
  containsSource: 'only folders, groups or archives can contain items',
  derivedEndpoints: 'derived links connect image or file items',
  referenceSource: 'reference links must start from a note or file',
  cycle: 'would create a cycle',
} as const;

const CONTAINER_KINDS: ReadonlySet<CanvasItemKind> = new Set<CanvasItemKind>([
  'folder',
  'group',
  'archive',
]);
const MEDIA_KINDS: ReadonlySet<CanvasItemKind> = new Set<CanvasItemKind>(['image', 'file']);
const REFERENCE_SOURCE_KINDS: ReadonlySet<CanvasItemKind> = new Set<CanvasItemKind>([
  'note',
  'file',
]);
const CYCLE_GUARDED_KINDS: ReadonlySet<CanvasRelationKind> = new Set<CanvasRelationKind>([
  'derived',
  'contains',
]);

export function canSourceRelation(kind: CanvasItemKind, relationKind: CanvasRelationKind): boolean {
  switch (relationKind) {
    case 'contains':
      return CONTAINER_KINDS.has(kind);
    case 'derived':
      return MEDIA_KINDS.has(kind);
    case 'reference':
      return REFERENCE_SOURCE_KINDS.has(kind);
    case 'link':
      return true;
  }
}

export function canTargetRelation(kind: CanvasItemKind, relationKind: CanvasRelationKind): boolean {
  switch (relationKind) {
    case 'derived':
      return MEDIA_KINDS.has(kind);
    case 'contains':
    case 'reference':
    case 'link':
      return true;
  }
}

/** Builds the typed port descriptor (capabilities + colors) for a canvas item. */
export function getPortDescriptor(item: CanvasItem): PortDescriptor {
  const meta = PORT_KIND_META[item.kind];
  const sourceRelationKinds: CanvasRelationKind[] = [];
  const targetRelationKinds: CanvasRelationKind[] = [];
  const portTypes: Partial<Record<CanvasRelationKind, string>> = {};
  const portType = ITEM_PORT_TYPES[item.kind];

  for (const relationKind of Object.keys(RELATION_PORT_TYPES) as CanvasRelationKind[]) {
    if (canSourceRelation(item.kind, relationKind)) {
      sourceRelationKinds.push(relationKind);
      portTypes[relationKind] = portType;
    }
    if (canTargetRelation(item.kind, relationKind)) {
      targetRelationKinds.push(relationKind);
      if (portTypes[relationKind] === undefined) {
        portTypes[relationKind] = portType;
      }
    }
  }

  return {
    itemId: item.id,
    kind: item.kind,
    label: meta.label,
    color: meta.color,
    sourceRelationKinds,
    targetRelationKinds,
    portTypes,
  };
}

/**
 * True when adding `sourceId -> targetId` to the directed graph formed by
 * relations of the same kind would introduce a cycle. Uses RealFlow's
 * `FlowStore.wouldCreateCycle` on a lightweight store synced from those edges.
 */
export function wouldCreateKindCycle(
  candidate: Pick<ConnectionCandidate, 'sourceId' | 'targetId' | 'kind'>,
  relations: Iterable<CanvasRelation>,
): boolean {
  if (candidate.sourceId === candidate.targetId) {
    return true;
  }
  const edges = [];
  for (const relation of relations) {
    if (relation.kind !== candidate.kind) {
      continue;
    }
    edges.push({
      id: relation.id,
      source: relation.sourceId,
      target: relation.targetId,
    });
  }
  if (edges.length === 0) {
    return false;
  }
  const probe = new FlowStore({ edges });
  return probe.wouldCreateCycle(candidate.sourceId, candidate.targetId);
}

/**
 * Pure connection validator implementing typed port rules:
 * duplicate detection, self loops, kind-based endpoint rules and cycle
 * prevention for container (`contains`) and derivative (`derived`) chains.
 */
export function validateConnectionCandidate(
  candidate: ConnectionCandidate,
  snapshot: ConnectionValidationSnapshot,
): true | string {
  const { sourceId, targetId, kind } = candidate;

  if (sourceId === targetId) {
    return CONNECTION_REJECTION_REASONS.selfLoop;
  }

  const source = snapshot.items.get(sourceId);
  const target = snapshot.items.get(targetId);
  if (!source || !target) {
    return CONNECTION_REJECTION_REASONS.missingNode;
  }

  const candidateSourceHandle = candidate.sourceHandle ?? null;
  const candidateTargetHandle = candidate.targetHandle ?? null;
  for (const relation of snapshot.relations.values()) {
    if (
      relation.kind === kind &&
      relation.sourceId === sourceId &&
      relation.targetId === targetId &&
      (relation.sourceHandle ?? null) === candidateSourceHandle &&
      (relation.targetHandle ?? null) === candidateTargetHandle
    ) {
      return CONNECTION_REJECTION_REASONS.duplicate;
    }
  }

  switch (kind) {
    case 'contains':
      if (!CONTAINER_KINDS.has(source.kind)) {
        return CONNECTION_REJECTION_REASONS.containsSource;
      }
      break;
    case 'derived':
      if (!MEDIA_KINDS.has(source.kind) || !MEDIA_KINDS.has(target.kind)) {
        return CONNECTION_REJECTION_REASONS.derivedEndpoints;
      }
      break;
    case 'reference':
      if (!REFERENCE_SOURCE_KINDS.has(source.kind)) {
        return CONNECTION_REJECTION_REASONS.referenceSource;
      }
      break;
    case 'link':
      break;
  }

  if (
    CYCLE_GUARDED_KINDS.has(kind) &&
    wouldCreateKindCycle(candidate, snapshot.relations.values())
  ) {
    return CONNECTION_REJECTION_REASONS.cycle;
  }

  return true;
}

/** Structured variant of {@link validateConnectionCandidate} for UI feedback. */
export function checkConnection(
  candidate: ConnectionCandidate,
  snapshot: ConnectionValidationSnapshot,
): ValidationResult {
  const verdict = validateConnectionCandidate(candidate, snapshot);
  if (verdict === true) {
    return { valid: true, reason: null };
  }
  return { valid: false, reason: verdict };
}

/** Builds the validator function suitable for `ctx.canvasState.setConnectionValidator`. */
export function createConnectionValidator(): ConnectionValidator {
  return (candidate, snapshot) => validateConnectionCandidate(candidate, snapshot);
}

/**
 * Registers typed port validation on the canvas state service. Returns the
 * disposer that uninstalls the validator (called from the plugin cleanup).
 */
export function registerConnectionValidation(ctx: Context): () => void {
  // Unwrap the traceable Cordis proxy: the core disposer compares the stored
  // validator against the argument by identity, which fails through the proxy.
  return unwrapService(ctx.canvasState).setConnectionValidator(createConnectionValidator());
}
