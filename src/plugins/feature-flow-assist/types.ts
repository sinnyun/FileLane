import type { Edge, Node } from '@realflow/core';
import type {
  CanvasItem,
  CanvasItemKind,
  CanvasRelation,
  CanvasRelationKind,
} from '@shared/domain';

/**
 * Serializable clipboard payload produced by RealFlow's `FlowStore.copy()`.
 * Nodes keep a full CanvasItem clone inside `data.item` so pasting can rebuild
 * every domain field after RealFlow assigns fresh ids.
 */
export interface ClipboardPayload {
  nodes: Node[];
  edges: Edge[];
}

/** Result of pasting a clipboard payload into the canvas state. */
export interface PasteResult {
  items: CanvasItem[];
  relations: CanvasRelation[];
  selectedIds: string[];
}

/** Outcome of validating a would-be connection (`true` or a rejection reason). */
export type ConnectionVerdict = true | string;

/** Structured validation result, convenient for UI feedback. */
export interface ValidationResult {
  valid: boolean;
  reason: string | null;
}

/** Visual port metadata for a CanvasItem kind. */
export interface PortKindMeta {
  label: string;
  color: string;
}

/** Port capabilities derived from the item kind and the relation rules. */
export interface PortDescriptor {
  itemId: string;
  kind: CanvasItemKind;
  label: string;
  color: string;
  /** Relation kinds this item may emit as a source endpoint. */
  sourceRelationKinds: CanvasRelationKind[];
  /** Relation kinds this item may accept as a target endpoint. */
  targetRelationKinds: CanvasRelationKind[];
  /** Port type tag keyed by every relation kind the item can participate in. */
  portTypes: Partial<Record<CanvasRelationKind, string>>;
}

/** Options accepted by the clipboard helpers. */
export interface ClipboardOptions {
  offset?: { x: number; y: number };
}
