import { noteWrapperAttributes } from './notePreview';
import { MarkerType } from '@xyflow/react';
import type { CanvasItem, CanvasRelation, Viewport, ViewportBounds } from '@shared/domain';
import { DEFAULT_CANVAS_EDGE_APPEARANCE, edgeDashPattern, isExplicitCanvasEdgeRoute, type CanvasEdgeAppearance } from '@shared/edgeAppearance';
import { countChildrenByGroup } from './groups';
import { RELATION_KIND_COLORS, relationKindToEdgeType, type RelationEdgeData } from './edgeMeta';
import {
  LINEAGE_RELATION_DIM_OPACITY,
  lineageNodeOpacity,
  lineageNodeRole,
  lineageRelationOpacity,
  type LineageView,
} from './lineage';
import { buildSchemaCardLayout, type SchemaCardLayout } from './schemaCards';
import { getExpandedSubFolderKeys } from './subfolderFlow';
import type { RelationCardModelLike } from './services';
import type { CollapsedRenderInfo } from './visibility';
import type {
  CanvasFlowEdge,
  CanvasFlowNode,
  ContainerSize,
  ExpandArchiveHandler,
  RfViewportInput,
} from '../types';

/**
 * Optional render-time overlays contributed by sibling feature plugins
 * (lineage highlight, collapsed containers, schema cards). Every field is
 * optional so the converter keeps working with plain core state.
 */
export interface FlowNodeRenderOptions {
  lineage?: LineageView;
  hiddenIds?: ReadonlySet<string>;
  collapsed?: ReadonlyMap<string, CollapsedRenderInfo>;
  schemaCards?: ReadonlyMap<string, RelationCardModelLike>;
  relations?: ReadonlyMap<string, CanvasRelation>;
  workbenchIds?: ReadonlySet<string>;
  workbenchHiddenIds?: ReadonlySet<string>;
}

export interface FlowEdgeRenderOptions {
  lineage?: LineageView;
  appearance?: CanvasEdgeAppearance;
}

/**
 * Hard cap on preview tiles embedded inside a single collapsed/canvas FolderNode
 * card. Prevents DOM explosion when a folder contains hundreds of children;
 * remaining items are surfaced via the "+N more" indicator and virtualized
 * QuickPeek / SideExpand drawers.
 */
export const MAX_FOLDER_CARD_PREVIEWS = 24;

export const EDGE_MARKER_END = {
  type: MarkerType.ArrowClosed,
  color: '#7c8599',
  width: 16,
  height: 16,
} as const;

/** A live/serialized viewport may never contain NaN or infinite values. */
export function isFiniteFlowViewport(viewport: RfViewportInput): boolean {
  return Number.isFinite(viewport.x) && Number.isFinite(viewport.y) &&
    Number.isFinite(viewport.zoom) && viewport.zoom > 0;
}

export function safeFlowViewport(viewport: RfViewportInput): RfViewportInput {
  return {
    x: Number.isFinite(viewport.x) ? viewport.x : 0,
    y: Number.isFinite(viewport.y) ? viewport.y : 0,
    zoom: Number.isFinite(viewport.zoom) && viewport.zoom > 0 ? viewport.zoom : 1,
  };
}

export function computeViewportBounds(
  viewport: RfViewportInput,
  container: ContainerSize,
): ViewportBounds {
  viewport = safeFlowViewport(viewport);
  const safeZoom = viewport.zoom;
  const width = Number.isFinite(container.width) && container.width > 0 ? container.width : 1280;
  const height = Number.isFinite(container.height) && container.height > 0 ? container.height : 720;

  return {
    minX: -viewport.x / safeZoom,
    minY: -viewport.y / safeZoom,
    maxX: (width - viewport.x) / safeZoom,
    maxY: (height - viewport.y) / safeZoom,
  };
}

export function toViewport(viewport: RfViewportInput, container: ContainerSize): Viewport {
  viewport = safeFlowViewport(viewport);
  const safeZoom = viewport.zoom;
  const width = Number.isFinite(container.width) && container.width > 0 ? container.width : 1280;
  const height = Number.isFinite(container.height) && container.height > 0 ? container.height : 720;

  return {
    x: viewport.x,
    y: viewport.y,
    zoom: safeZoom,
    width,
    height,
    bounds: computeViewportBounds(viewport, { width, height }),
  };
}

/**
 * Converts canvas items into controlled React Flow nodes.
 *
 * Positions stay ABSOLUTE world coordinates (no React Flow `parentId`
 * nesting). Group-like items are emitted first so they paint underneath the
 * cards they contain, and a stable sort keeps the remaining order.
 *
 * The optional fourth argument carries render-time overlays from sibling
 * plugins: hidden ids (collapsed containers), collapsed container badges,
 * lineage dimming/rings, and schema-card layouts.
 */
export function toFlowNodes(
  items: ReadonlyMap<string, CanvasItem>,
  selection: ReadonlySet<string>,
  onExpandArchive: ExpandArchiveHandler,
  options?: FlowNodeRenderOptions,
): CanvasFlowNode[] {
  const hiddenIds = options?.hiddenIds;
  const collapsed = options?.collapsed;
  const lineage = options?.lineage;
  const schemaCards = options?.schemaCards;
  const relations = options?.relations;

  const groups: CanvasItem[] = [];
  const rest: CanvasItem[] = [];
  for (const item of items.values()) {
    if (options?.workbenchHiddenIds?.has(item.id) ||
      (!options?.workbenchIds?.has(item.id) && hiddenIds?.has(item.id)) || item.metadata.swimlane === true) {
      continue;
    }
    if (item.kind === 'group' || item.kind === 'folder') {
      groups.push(item);
    } else {
      rest.push(item);
    }
  }

  const ordered = [...groups, ...rest];
  const childCounts = countChildrenByGroup(items);
  const expandedSubKeysByGroup = relations ? getExpandedSubFolderKeys(items, relations) : null;
  const childPreviewsByGroup = new Map<string, CanvasItem[]>();
  const childIdsByGroup = new Map<string, Set<string>>();
  const referencedIdsByGroup = new Map<string, Set<string>>();

  const addPreview = (groupId: string, candidate: CanvasItem, referenced: boolean): void => {
    let seen = childIdsByGroup.get(groupId);
    if (!seen) {
      seen = new Set();
      childIdsByGroup.set(groupId, seen);
    }
    if (seen.has(candidate.id)) {
      if (referenced) {
        let refSet = referencedIdsByGroup.get(groupId);
        if (!refSet) {
          refSet = new Set();
          referencedIdsByGroup.set(groupId, refSet);
        }
        refSet.add(candidate.id);
      }
      return;
    }
    seen.add(candidate.id);
    let list = childPreviewsByGroup.get(groupId);
    if (!list) {
      list = [];
      childPreviewsByGroup.set(groupId, list);
    }
    list.push(candidate);
    if (referenced) {
      let refSet = referencedIdsByGroup.get(groupId);
      if (!refSet) {
        refSet = new Set();
        referencedIdsByGroup.set(groupId, refSet);
      }
      refSet.add(candidate.id);
    }
  };

  for (const candidate of items.values()) {
    const parentId = candidate.parentGroupId;
    if (!parentId) {
      continue;
    }
    addPreview(parentId, candidate, false);
  }

  // Keep files that were dragged out onto the canvas (connected by `contains`
  // with `parentGroupId === null`) visible inside their source folder, marked
  // as referenced.
  if (relations) {
    for (const rel of relations.values()) {
      if (rel.kind !== 'contains') {
        continue;
      }
      const source = items.get(rel.sourceId);
      const target = items.get(rel.targetId);
      if (!source || !target || (source.kind !== 'folder' && source.kind !== 'group')) {
        continue;
      }
      const isReferencedOut = target.parentGroupId !== source.id;
      addPreview(source.id, target, isReferencedOut);
    }
  }
  for (const [groupId, list] of childPreviewsByGroup) {
    list.sort((a, b) => {
      const aHasImg =
        a.kind === 'image' && Boolean(a.displayUrl)
          ? 0
          : a.kind === 'image'
            ? 1
            : a.kind === 'folder'
              ? 2
              : 3;
      const bHasImg =
        b.kind === 'image' && Boolean(b.displayUrl)
          ? 0
          : b.kind === 'image'
            ? 1
            : b.kind === 'folder'
              ? 2
              : 3;
      return aHasImg - bHasImg;
    });
    if (list.length > MAX_FOLDER_CARD_PREVIEWS) {
      childPreviewsByGroup.set(groupId, list.slice(0, MAX_FOLDER_CARD_PREVIEWS));
    }
  }
  const nodes: CanvasFlowNode[] = [];
  for (const item of ordered) {
    const childCount = childCounts.get(item.id);
    const childPreviews =
      item.kind === 'folder' || item.kind === 'group'
        ? childPreviewsByGroup.get(item.id)
        : undefined;
    const referencedSet = referencedIdsByGroup.get(item.id);
    const referencedChildIds =
      referencedSet && referencedSet.size > 0 ? Array.from(referencedSet) : undefined;
    const expandedChildKeys =
      item.kind === 'folder' || item.kind === 'group'
        ? expandedSubKeysByGroup?.get(item.id)
        : undefined;
    const collapsedInfo = collapsed?.get(item.id);
    const role = lineage ? lineageNodeRole(lineage, item.id) : null;
    const opacity = lineage ? lineageNodeOpacity(lineage, item.id) : 1;
    const inWorkbench = options?.workbenchIds?.has(item.id) === true;
    const schemaModel = inWorkbench ? undefined : schemaCards?.get(item.id);
    const schema: SchemaCardLayout | undefined = schemaModel
      ? buildSchemaCardLayout(schemaModel)
      : undefined;
    const width = item.size.width;
    const height = schema ? Math.max(item.size.height, schema.height) : item.size.height;

    const data: CanvasFlowNode['data'] = {
      item,
      onExpandArchive,
      ...(childCount !== undefined ? { childCount } : {}),
      ...(childPreviews && childPreviews.length > 0 ? { childPreviews } : {}),
      ...(referencedChildIds ? { referencedChildIds } : {}),
      ...(expandedChildKeys && expandedChildKeys.length > 0 ? { expandedChildKeys } : {}),
      ...(collapsedInfo
        ? { collapsedHiddenCount: collapsedInfo.hiddenCount, collapsed: true }
        : {}),
      ...(role ? { lineageRole: role } : {}),
      ...(schema ? { schema } : {}),
    };

    const isLocked = item.metadata.locked === true;
    nodes.push({
      id: item.id,
      type: 'canvasItem',
      position: { x: item.position.x, y: item.position.y },
      width,
      height,
      selected: selection.has(item.id),
      draggable: !isLocked && !inWorkbench,
      ...(!schema && !inWorkbench && (item.kind === 'folder' || item.kind === 'group') && item.metadata.folderCapsule !== true
        ? { dragHandle: '.fl-rf-folder-header' } : {}),
      deletable: !isLocked && !inWorkbench,
      zIndex: item.zIndex,
      ...(item.kind === 'note' ? { ariaLabel: item.title, domAttributes: noteWrapperAttributes(item) } : {}),
      style: {
        width,
        height,
        ...(opacity < 1 ? { opacity } : {}),
      },
      data,
    });
  }
  return nodes;
}

/** Selection-only changes must not reconstruct unrelated graph nodes. */
export function withFlowSelection(
  nodes: CanvasFlowNode[],
  selection: ReadonlySet<string>,
): CanvasFlowNode[] {
  let changed = false;
  const next = nodes.map((node) => {
    const selected = selection.has(node.id);
    if (Boolean(node.selected) === selected) return node;
    changed = true;
    return { ...node, selected };
  });
  return changed ? next : nodes;
}

function samePreviewList(a?: readonly CanvasItem[], b?: readonly CanvasItem[]): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function sameStringArray(a?: readonly string[], b?: readonly string[]): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Copies React Flow's runtime `measured` size from the previously rendered
 * nodes onto freshly built ones, and reuses unchanged `data` references so
 * `React.memo` on `CanvasItemNode` / `FolderNode` avoids needless subtree diffs.
 */
export function withPreservedMeasured(
  previous: readonly CanvasFlowNode[],
  next: CanvasFlowNode[],
): CanvasFlowNode[] {
  if (previous.length === 0) {
    return next;
  }
  const prevById = new Map<string, CanvasFlowNode>();
  for (const node of previous) {
    prevById.set(node.id, node);
  }
  return next.map((node) => {
    const prev = prevById.get(node.id);
    if (!prev) {
      return node;
    }

    const canReuseData =
      prev.data.item === node.data.item &&
      prev.data.onExpandArchive === node.data.onExpandArchive &&
      prev.data.childCount === node.data.childCount &&
      prev.data.collapsed === node.data.collapsed &&
      prev.data.collapsedHiddenCount === node.data.collapsedHiddenCount &&
      prev.data.lineageRole === node.data.lineageRole &&
      prev.data.schema === node.data.schema &&
      samePreviewList(prev.data.childPreviews, node.data.childPreviews) &&
      sameStringArray(prev.data.referencedChildIds, node.data.referencedChildIds) &&
      sameStringArray(prev.data.expandedChildKeys, node.data.expandedChildKeys);

    const measured = prev.measured;
    const keepMeasured =
      measured?.width !== undefined &&
      measured?.height !== undefined &&
      !(
        (node.width !== undefined && node.width !== measured.width) ||
        (node.height !== undefined && node.height !== measured.height)
      );

    // React Flow can retain its internal node and skip subscriptions only
    // when the outer object also survives an unrelated selection or move.
    if (
      canReuseData &&
      (keepMeasured || measured === undefined) &&
      !prev.dragging &&
      !prev.resizing &&
      prev.selected === node.selected &&
      prev.type === node.type &&
      prev.width === node.width &&
      prev.height === node.height &&
      prev.draggable === node.draggable &&
      prev.deletable === node.deletable &&
      prev.zIndex === node.zIndex &&
      prev.style?.opacity === node.style?.opacity &&
      prev.position.x === node.position.x &&
      prev.position.y === node.position.y
    ) {
      return prev;
    }

    if (!canReuseData && !keepMeasured) {
      return node;
    }

    return {
      ...node,
      ...(canReuseData ? { data: prev.data } : {}),
      ...(keepMeasured ? { measured: { width: measured.width, height: measured.height } } : {}),
    };
  });
}

/**
 * Converts canvas relations into controlled React Flow edges, mapping the
 * relation kind onto a dedicated edge renderer:
 *
 * - `link`      → `smart`      (obstacle-avoiding bezier, smart-edge)
 * - `reference` → `smartStep`  (obstacle-avoiding step, smart-edge)
 * - `contains`  → `smoothstep` (built-in)
 * - `derived`   → `orthogonal` (RealFlow orthogonal A* around nodes)
 *
 * Pass `forceType` to override the mapping (e.g. the "Smart routing" toggle
 * off → `'smoothstep'`). An explicit project appearance takes precedence, but
 * does not change relation data or their semantic color, port, marker, or ID.
 */
export function toFlowEdges(
  relations: ReadonlyMap<string, CanvasRelation>,
  forceType?: string,
  options?: FlowEdgeRenderOptions,
): CanvasFlowEdge[] {
  const lineage = options?.lineage;
  const appearance = options?.appearance ?? DEFAULT_CANVAS_EDGE_APPEARANCE;
  const explicitRoute = isExplicitCanvasEdgeRoute(appearance.route) ? appearance.route : undefined;
  const dash = edgeDashPattern(appearance);
  const edges: CanvasFlowEdge[] = [];
  for (const relation of relations.values()) {
    const type = explicitRoute ? 'appearance' : forceType ?? relationKindToEdgeType(relation.kind);
    const data: RelationEdgeData = {
      kind: relation.kind,
      relationId: relation.id,
      label: relation.label,
      ...(explicitRoute ? { appearanceRoute: explicitRoute } : {}),
    };
    const color = RELATION_KIND_COLORS[relation.kind] ?? '#7c8599';
    const opacity = lineage ? lineageRelationOpacity(lineage, relation.id) : 1;
    edges.push({
      id: relation.id,
      source: relation.sourceId,
      target: relation.targetId,
      sourceHandle: relation.sourceHandle ?? undefined,
      targetHandle: relation.targetHandle ?? undefined,
      type,
      label: relation.label ?? undefined,
      data,
      style: {
        stroke: color,
        strokeWidth: 1.75,
        ...(dash ? { strokeDasharray: dash } : {}),
        ...(opacity < 1 ? { opacity } : {}),
      },
      markerEnd: { ...EDGE_MARKER_END },
    });
  }
  return edges;
}

/** Re-exported for callers that style edges without rebuilding them. */
export { LINEAGE_RELATION_DIM_OPACITY };
