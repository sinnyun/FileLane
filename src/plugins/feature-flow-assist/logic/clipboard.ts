import { FlowStore } from '@realflow/core';
import type { Edge, Node } from '@realflow/core';
import type { Context } from 'cordis';
import type { GraphCommit } from '@core/services/state.service';
import type { CanvasItem, CanvasRelation, CanvasRelationKind, Point2D } from '@shared/domain';
import type { ClipboardPayload, PasteResult } from '../types';

/** Default offset applied to pasted / duplicated items so they don't overlap originals. */
export const DEFAULT_CLIPBOARD_OFFSET: Point2D = { x: 32, y: 32 };

interface ClipboardSlot {
  payload: ClipboardPayload;
  pasteCount: number;
}

interface RelationEdgeData extends Record<string, unknown> {
  kind: CanvasRelationKind;
  label: string | null;
  sourceHandle: string | null;
  targetHandle: string | null;
}

const RELATION_KINDS: readonly CanvasRelationKind[] = ['link', 'reference', 'contains', 'derived'];

/** Module-level clipboard storage, isolated per kernel root context. */
const clipboardByRoot = new WeakMap<Context, ClipboardSlot>();

/**
 * Monotonic sequence for generated relation ids. Kept module-level so ids stay
 * unique even after the plugin is disabled and re-enabled for the same kernel.
 */
let pasteSequence = 0;

function resolveClipboardKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCanvasRelationKind(value: unknown): value is CanvasRelationKind {
  return typeof value === 'string' && (RELATION_KINDS as readonly string[]).includes(value);
}

/** Deep-enough clone of a CanvasItem so clipboard payloads never alias live state. */
export function cloneCanvasItem(item: CanvasItem): CanvasItem {
  return {
    ...item,
    position: { x: item.position.x, y: item.position.y },
    size: { width: item.size.width, height: item.size.height },
    archiveSource: item.archiveSource ? { ...item.archiveSource } : null,
    metadata: { ...item.metadata },
  };
}

/**
 * Converts a CanvasItem into a RealFlow node. The full domain item is kept in
 * `data.item` so pasted nodes can be rebuilt into complete CanvasItem clones.
 */
export function toFlowNode(item: CanvasItem): Node {
  const node: Node = {
    id: item.id,
    position: { x: item.position.x, y: item.position.y },
    width: item.size.width,
    height: item.size.height,
    data: { item: cloneCanvasItem(item) },
  };
  if (item.parentGroupId !== null) {
    node.parentId = item.parentGroupId;
  }
  return node;
}

/** Converts a CanvasRelation into a RealFlow edge carrying the relation kind. */
export function toFlowEdge(relation: CanvasRelation): Edge {
  const data: RelationEdgeData = {
    kind: relation.kind,
    label: relation.label,
    sourceHandle: relation.sourceHandle ?? null,
    targetHandle: relation.targetHandle ?? null,
  };
  return {
    id: relation.id,
    source: relation.sourceId,
    target: relation.targetId,
    data,
  };
}

/** Builds a headless RealFlow FlowStore mirroring the given items and relations. */
export function buildFlowStore(
  items: Iterable<CanvasItem>,
  relations: Iterable<CanvasRelation>,
): FlowStore {
  return new FlowStore({
    nodes: Array.from(items, toFlowNode),
    edges: Array.from(relations, toFlowEdge),
  });
}

function readNodeItem(node: Node): CanvasItem | null {
  const raw = node.data?.item;
  if (!isRecord(raw) || typeof raw.id !== 'string') {
    return null;
  }
  return raw as unknown as CanvasItem;
}

function readEdgeData(edge: Edge): RelationEdgeData {
  const raw = edge.data;
  const kind = isRecord(raw) && isCanvasRelationKind(raw.kind) ? raw.kind : 'link';
  const label = isRecord(raw) && typeof raw.label === 'string' ? raw.label : null;
  const sourceHandle =
    isRecord(raw) && typeof raw.sourceHandle === 'string' ? raw.sourceHandle : null;
  const targetHandle =
    isRecord(raw) && typeof raw.targetHandle === 'string' ? raw.targetHandle : null;
  return { kind, label, sourceHandle, targetHandle };
}

/**
 * Pure copy helper: builds a RealFlow store from the given graph and captures
 * the requested ids plus every relation wholly between them.
 */
export function copyItems(
  items: Iterable<CanvasItem>,
  relations: Iterable<CanvasRelation>,
  ids: readonly string[],
): ClipboardPayload {
  if (ids.length === 0) {
    return { nodes: [], edges: [] };
  }
  const store = buildFlowStore(items, relations);
  return store.copy([...ids]);
}

/** Captures the current selection into the per-context clipboard. */
export function copySelection(ctx: Context): ClipboardPayload | null {
  const state = ctx.canvasState.getState();
  const ids = Array.from(state.selection);
  if (ids.length === 0) {
    return null;
  }
  const payload = copyItems(state.items.values(), state.relations.values(), ids);
  if (payload.nodes.length === 0) {
    return null;
  }
  clipboardByRoot.set(resolveClipboardKey(ctx), { payload, pasteCount: 0 });
  return payload;
}

/** Returns the clipboard payload for this context without mutating it. */
export function getClipboard(ctx: Context): ClipboardPayload | null {
  return clipboardByRoot.get(resolveClipboardKey(ctx))?.payload ?? null;
}

/** Clears the per-context clipboard. */
export function clearClipboard(ctx: Context): void {
  clipboardByRoot.delete(resolveClipboardKey(ctx));
}

/** Removes all module-level state associated with this context (plugin dispose). */
export function disposeClipboardState(ctx: Context): void {
  clipboardByRoot.delete(resolveClipboardKey(ctx));
}

function allocateRelationId(
  relations: ReadonlyMap<string, CanvasRelation>,
  batch: number,
  index: number,
): string {
  const base = `rel-${batch}-${index}`;
  let candidate = base;
  let attempt = 0;
  while (relations.has(candidate)) {
    attempt += 1;
    candidate = `${base}-${attempt}`;
  }
  return candidate;
}

/**
 * Pastes the per-context clipboard payload as ONE undoable commit. RealFlow's
 * `FlowStore.paste()` assigns fresh node/edge ids and preserves internal edge
 * topology; we then rebuild full CanvasItem clones and CanvasRelation records.
 */
export function pasteClipboard(ctx: Context, offset?: Point2D): PasteResult | null {
  const key = resolveClipboardKey(ctx);
  const slot = clipboardByRoot.get(key);
  const payload = slot?.payload;
  if (!slot || !payload || payload.nodes.length === 0) {
    return null;
  }

  let delta: Point2D;
  if (offset) {
    delta = { x: offset.x, y: offset.y };
  } else {
    slot.pasteCount += 1;
    delta = {
      x: DEFAULT_CLIPBOARD_OFFSET.x * slot.pasteCount,
      y: DEFAULT_CLIPBOARD_OFFSET.y * slot.pasteCount,
    };
  }
  const scratch = new FlowStore();
  const pasted = scratch.paste(payload, delta);

  const state = ctx.canvasState.getState();

  const items: CanvasItem[] = [];
  for (const nodeId of pasted.nodeIds) {
    const node = scratch.getNode(nodeId);
    if (!node) {
      continue;
    }
    const original = readNodeItem(node);
    if (!original) {
      continue;
    }
    const parentGroupId = node.parentId ?? original.parentGroupId ?? null;
    items.push({
      id: node.id,
      kind: original.kind,
      title: original.title,
      sourcePath: original.sourcePath,
      archiveSource: original.archiveSource ? { ...original.archiveSource } : null,
      mimeType: original.mimeType,
      position: { x: node.position.x, y: node.position.y },
      size: {
        width: node.width ?? original.size.width,
        height: node.height ?? original.size.height,
      },
      rotation: original.rotation,
      zIndex: original.zIndex,
      parentGroupId,
      displayUrl: original.displayUrl,
      loadedLod: original.loadedLod,
      metadata: { ...original.metadata, pastedFrom: original.id },
    });
  }

  const relations: CanvasRelation[] = [];
  if (pasted.edgeIds.length > 0) {
    const batch = ++pasteSequence;
    pasted.edgeIds.forEach((edgeId, index) => {
      const edge = scratch.getEdge(edgeId);
      if (!edge) {
        return;
      }
      const data = readEdgeData(edge);
      const relation: CanvasRelation = {
        id: allocateRelationId(state.relations, batch, index),
        sourceId: edge.source,
        targetId: edge.target,
        kind: data.kind,
        label: data.label,
      };
      if (data.sourceHandle !== null) {
        relation.sourceHandle = data.sourceHandle;
      }
      if (data.targetHandle !== null) {
        relation.targetHandle = data.targetHandle;
      }
      relations.push(relation);
    });
  }

  if (items.length === 0) {
    return null;
  }

  const commit: GraphCommit = { upserts: items };
  if (relations.length > 0) {
    const nextRelations = new Map(state.relations);
    for (const relation of relations) {
      nextRelations.set(relation.id, relation);
    }
    commit.relations = nextRelations;
  }

  // One setState => one zundo history entry: items + relations change atomically.
  ctx.canvasState.commitGraph(commit);
  const selectedIds = items.map((item) => item.id);
  ctx.canvasState.setSelection(selectedIds, false);

  return { items, relations, selectedIds };
}

/** Emits the core duplicate intent for explicit ids (used by context menu). */
export function duplicateItems(
  ctx: Context,
  ids: readonly string[],
  offset: Point2D = DEFAULT_CLIPBOARD_OFFSET,
): boolean {
  if (ids.length === 0) {
    return false;
  }
  ctx.emit('intent:duplicate-items', {
    ids: [...ids],
    offset: { x: offset.x, y: offset.y },
  });
  return true;
}

/** Duplicates the current selection through the core `intent:duplicate-items` handler. */
export function duplicateSelection(
  ctx: Context,
  offset: Point2D = DEFAULT_CLIPBOARD_OFFSET,
): boolean {
  const ids = Array.from(ctx.canvasState.getState().selection);
  return duplicateItems(ctx, ids, offset);
}
