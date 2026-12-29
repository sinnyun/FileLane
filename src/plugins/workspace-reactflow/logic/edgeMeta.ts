import type { CanvasItem, CanvasItemKind, CanvasRelationKind, Point2D } from '@shared/domain';
import type { ExplicitCanvasEdgeRoute } from '@shared/edgeAppearance';

export type RelationEdgeType = 'smart' | 'smartStep' | 'smoothstep' | 'orthogonal';

export const RELATION_KINDS: readonly CanvasRelationKind[] = [
  'link',
  'reference',
  'contains',
  'derived',
];

export const RELATION_KIND_COLORS: Record<CanvasRelationKind, string> = {
  link: '#60a5fa',
  reference: '#fbbf24',
  contains: '#34d399',
  derived: '#c084fc',
};

export const RELATION_KIND_EDGE_TYPES: Record<CanvasRelationKind, RelationEdgeType> = {
  link: 'smart',
  reference: 'smartStep',
  contains: 'smoothstep',
  derived: 'orthogonal',
};

export function relationKindToEdgeType(kind: CanvasRelationKind): RelationEdgeType {
  return RELATION_KIND_EDGE_TYPES[kind] ?? 'smoothstep';
}

export function cycleRelationKind(kind: CanvasRelationKind): CanvasRelationKind {
  const index = RELATION_KINDS.indexOf(kind);
  return RELATION_KINDS[(index + 1) % RELATION_KINDS.length] ?? 'link';
}

export function isRelationKind(value: unknown): value is CanvasRelationKind {
  return typeof value === 'string' && (RELATION_KINDS as readonly string[]).includes(value);
}

export interface RelationEdgeData extends Record<string, unknown> {
  kind: CanvasRelationKind;
  relationId: string;
  label: string | null;
  appearanceRoute?: ExplicitCanvasEdgeRoute;
}

/**
 * Safely narrows the untyped `data` bag React Flow hands to custom edges.
 */
export function readRelationEdgeData(data: unknown): RelationEdgeData | null {
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const record = data as Record<string, unknown>;
  if (!isRelationKind(record.kind) || typeof record.relationId !== 'string') {
    return null;
  }
  const label = typeof record.label === 'string' ? record.label : null;
  return { kind: record.kind, relationId: record.relationId, label };
}

export const KIND_PORT_COLORS: Record<CanvasItemKind, string> = {
  image: '#f472b6',
  file: '#60a5fa',
  note: '#fbbf24',
  folder: '#34d399',
  group: '#34d399',
  archive: '#c084fc',
};

export const DEFAULT_PORT_COLOR = '#94a3b8';

export const INPUT_PORT_ACCEPTED_KINDS: readonly CanvasItemKind[] = [
  'image',
  'file',
  'note',
  'folder',
  'group',
  'archive',
];

export const OUTPUT_PORT_TYPES: readonly CanvasRelationKind[] = RELATION_KINDS;

export function getPortColor(kind: CanvasItemKind): string {
  return KIND_PORT_COLORS[kind] ?? DEFAULT_PORT_COLOR;
}

export const INPUT_PORT_TOOLTIP = `输入：接受 ${INPUT_PORT_ACCEPTED_KINDS.join(' / ')}`;
export const OUTPUT_PORT_TOOLTIP = `输出：${OUTPUT_PORT_TYPES.join(', ')}`;

export const INSERTED_NODE_SIZE = { width: 80, height: 40 } as const;
export const INSERTED_NODE_TITLE = '插入节点';

let insertedNodeCounter = 0;

export interface InsertedNodeOptions {
  now?: number;
  counter?: number;
}

/**
 * Builds the `note` item inserted on a connection (Dify / Sim Studio style
 * quick insert). Pure for testability — pass `now`/`counter` to pin the id.
 */
export function createInsertedNoteItem(
  center: Point2D,
  options: InsertedNodeOptions = {},
): CanvasItem {
  insertedNodeCounter += 1;
  const now = options.now ?? Date.now();
  const counter = options.counter ?? insertedNodeCounter;
  return {
    id: `note-${now}-${counter}`,
    kind: 'note',
    title: INSERTED_NODE_TITLE,
    sourcePath: null,
    archiveSource: null,
    mimeType: null,
    position: {
      x: center.x - INSERTED_NODE_SIZE.width / 2,
      y: center.y - INSERTED_NODE_SIZE.height / 2,
    },
    size: { width: INSERTED_NODE_SIZE.width, height: INSERTED_NODE_SIZE.height },
    rotation: 0,
    zIndex: 5,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: { manual: true },
  };
}
