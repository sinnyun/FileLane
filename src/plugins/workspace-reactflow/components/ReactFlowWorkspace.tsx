import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  useReactFlow,
  useUpdateNodeInternals,
  type EdgeMouseHandler,
  type EdgeTypes,
  type NodeMouseHandler,
  type NodeTypes,
  type OnConnect,
  type OnEdgesDelete,
  type OnNodeDrag,
  type OnNodesChange,
  type OnNodesDelete,
  type OnSelectionChangeParams,
  type Viewport as RfViewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Context } from 'cordis';
import type { AssistGuide } from '@core/services/assist.service';
import type { Point2D } from '@shared/domain';
import type { WorkspaceComponentProps } from '@core/services/workspace.service';
import {
  toFlowEdges,
  toFlowNodes,
  toViewport,
  withPreservedMeasured,
  type FlowEdgeRenderOptions,
  type FlowNodeRenderOptions,
} from '../logic/converters';
import {
  createInsertedNoteItem,
  RELATION_KINDS,
  RELATION_KIND_COLORS,
} from '../logic/edgeMeta';
import { computeReparents, type MovedNodeSnapshot } from '../logic/groups';
import {
  EMPTY_LINEAGE_VIEW,
  buildLineageView,
  type LineagePayloadLike,
  type LineageView,
} from '../logic/lineage';
import {
  getFileRelationCardService,
  getFolderContainerService,
  type FileRelationCardServiceLike,
  type FolderContainerServiceLike,
  type RelationCardModelLike,
} from '../logic/services';
import { snapDragPositions, type SnapRect, type SnapSize } from '../logic/snap';
import { computeVisibleGraph, visibleGraphsEqual, type VisibleGraph } from '../logic/visibility';
import type { CanvasFlowEdge, CanvasFlowNode } from '../types';
import { WorkspaceActionsContext, type WorkspaceActions } from '../types/workspaceActions';
import { CanvasItemNode } from './CanvasNodes';
import {
  OrthogonalEdgeView,
  SmartBezierEdgeView,
  SmartStepEdgeView,
  SmoothStepEdgeView,
} from './WorkspaceEdges';
import './ReactFlowWorkspace.css';

const NODE_TYPES: NodeTypes = {
  canvasItem: CanvasItemNode,
};

const EDGE_TYPES: EdgeTypes = {
  smart: SmartBezierEdgeView,
  smartStep: SmartStepEdgeView,
  smoothstep: SmoothStepEdgeView,
  orthogonal: OrthogonalEdgeView,
};

const SNAP_THRESHOLD = 6;
const REJECTION_TOAST_MS = 2500;

const SMART_ROUTING_LEGEND: Array<{ kind: (typeof RELATION_KINDS)[number]; routing: string }> = [
  { kind: 'link', routing: 'bezier smart' },
  { kind: 'reference', routing: 'step smart' },
  { kind: 'contains', routing: 'smoothstep' },
  { kind: 'derived', routing: 'orthogonal' },
];

function selectionSetsEqual(a: ReadonlySet<string>, b: readonly string[]): boolean {
  if (a.size !== b.length) {
    return false;
  }
  for (const id of b) {
    if (!a.has(id)) {
      return false;
    }
  }
  return true;
}

function guidesEqual(a: readonly AssistGuide[], b: readonly AssistGuide[]): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.axis !== right.axis ||
      left.value !== right.value ||
      left.from !== right.from ||
      left.to !== right.to
    ) {
      return false;
    }
  }
  return true;
}

interface NodeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function resolveNodeSize(node: CanvasFlowNode): SnapSize {
  const width = node.width ?? node.measured?.width ?? node.data.item.size.width;
  const height = node.height ?? node.measured?.height ?? node.data.item.size.height;
  return { width, height };
}

function resolveNodeRect(node: CanvasFlowNode): NodeRect {
  const size = resolveNodeSize(node);
  return { x: node.position.x, y: node.position.y, width: size.width, height: size.height };
}

interface RenderOverlays {
  lineage: LineageView;
  visible: VisibleGraph;
  folderContainer: FolderContainerServiceLike | undefined;
  schemaMode: boolean;
  schemaModels: Map<string, RelationCardModelLike>;
}

function buildNodeOverlays(overlays: RenderOverlays): FlowNodeRenderOptions {
  return {
    lineage: overlays.lineage,
    hiddenIds: overlays.visible.hiddenIds,
    collapsed: overlays.visible.collapsed,
    schemaCards: overlays.schemaMode ? overlays.schemaModels : undefined,
  };
}

function buildEdgeOverlays(overlays: RenderOverlays): FlowEdgeRenderOptions {
  return { lineage: overlays.lineage };
}

type OverlayUpdater = (prev: RenderOverlays) => RenderOverlays;

function readSchemaModels(ctx: Context): Map<string, RelationCardModelLike> {
  const cardService = getFileRelationCardService(ctx);
  if (!cardService) {
    return new Map();
  }
  try {
    return cardService.getAllModels();
  } catch {
    return new Map();
  }
}

function computeVisibleGraphSafe(ctx: Context): VisibleGraph {
  const folderContainer = getFolderContainerService(ctx);
  try {
    return computeVisibleGraph(folderContainer);
  } catch {
    return computeVisibleGraph(undefined);
  }
}

function readOverlays(ctx: Context): RenderOverlays {
  const folderContainer = getFolderContainerService(ctx);
  const visible = computeVisibleGraphSafe(ctx);
  const cardService: FileRelationCardServiceLike | undefined = getFileRelationCardService(ctx);
  const schemaMode = cardService ? cardService.isSchemaMode() : false;
  const schemaModels = schemaMode
    ? readSchemaModels(ctx)
    : new Map<string, RelationCardModelLike>();
  return {
    lineage: EMPTY_LINEAGE_VIEW,
    visible,
    folderContainer,
    schemaMode,
    schemaModels,
  };
}

function HelperLines({ guides }: { guides: readonly AssistGuide[] }) {
  if (guides.length === 0) {
    return null;
  }
  return (
    <ViewportPortal>
      {guides.map((guide, index) => {
        const length = Math.max(0, guide.to - guide.from);
        const style: CSSProperties =
          guide.axis === 'x'
            ? { position: 'absolute', left: guide.value, top: guide.from, width: 1, height: length }
            : {
                position: 'absolute',
                left: guide.from,
                top: guide.value,
                width: length,
                height: 1,
              };
        return (
          <div
            key={`${guide.axis}-${guide.value}-${index}`}
            className={`fl-rf-guide fl-rf-guide--${guide.axis}`}
            style={style}
            data-guide-axis={guide.axis}
            data-guide-value={guide.value}
          />
        );
      })}
    </ViewportPortal>
  );
}

function WorkspaceCanvas({ ctx }: WorkspaceComponentProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { fitView } = useReactFlow<CanvasFlowNode, CanvasFlowEdge>();
  const updateNodeInternals = useUpdateNodeInternals();

  const subscribe = useCallback(
    (onStoreChange: () => void) => ctx.canvasState.subscribe(onStoreChange),
    [ctx],
  );
  const getSnapshot = useCallback(() => ctx.canvasState.getState(), [ctx]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const handleExpandArchive = useCallback(
    (itemId: string, archivePath: string) => {
      ctx.emit('intent:expand-archive', { itemId, archivePath });
    },
    [ctx],
  );

  // Render-time overlays contributed by sibling feature plugins (lineage
  // highlight, collapsed containers, schema cards). State drives rendering;
  // the ref mirrors it for event callbacks and subscriptions.
  const [overlays, setOverlays] = useState<RenderOverlays>(() => readOverlays(ctx));
  const overlaysRef = useRef<RenderOverlays>(overlays);
  const [nodes, setNodes] = useState<CanvasFlowNode[]>(() =>
    toFlowNodes(state.items, state.selection, handleExpandArchive, buildNodeOverlays(overlays)),
  );
  const nodesRef = useRef<CanvasFlowNode[]>(nodes);
  const commitNodes = useCallback((next: CanvasFlowNode[]) => {
    nodesRef.current = next;
    setNodes(next);
  }, []);
  const activeDragIdsRef = useRef<Set<string>>(new Set());

  const rebuildNodes = useCallback(
    (nextOverlays: RenderOverlays) => {
      const current = ctx.canvasState.getState();
      const built = withPreservedMeasured(
        nodesRef.current,
        toFlowNodes(
          current.items,
          current.selection,
          handleExpandArchive,
          buildNodeOverlays(nextOverlays),
        ),
      );
      // Keep locally snapped positions for nodes currently being dragged.
      const dragIds = activeDragIdsRef.current;
      if (dragIds.size === 0) {
        commitNodes(built);
        return;
      }
      const localById = new Map(nodesRef.current.map((n) => [n.id, n]));
      commitNodes(
        built.map((node) => {
          if (!dragIds.has(node.id)) {
            return node;
          }
          const local = localById.get(node.id);
          return local ? { ...node, position: { ...local.position }, dragging: true } : node;
        }),
      );
    },
    [commitNodes, ctx, handleExpandArchive],
  );

  const applyOverlays = useCallback(
    (updater: OverlayUpdater) => {
      const next = updater(overlaysRef.current);
      if (next === overlaysRef.current) {
        return;
      }
      overlaysRef.current = next;
      setOverlays(next);
      rebuildNodes(next);
    },
    [rebuildNodes],
  );

  const refreshContainerOverlays = useCallback(() => {
    applyOverlays((prev) => {
      const nextVisible = computeVisibleGraphSafe(ctx);
      const nextService = getFolderContainerService(ctx);
      if (prev.folderContainer === nextService && visibleGraphsEqual(prev.visible, nextVisible)) {
        return prev;
      }
      return { ...prev, visible: nextVisible, folderContainer: nextService };
    });
  }, [applyOverlays, ctx]);

  const refreshSchemaOverlays = useCallback(() => {
    const service = getFileRelationCardService(ctx);
    const schemaMode = service ? service.isSchemaMode() : false;
    applyOverlays((prev) => {
      if (!schemaMode) {
        return prev.schemaMode ? { ...prev, schemaMode: false, schemaModels: new Map() } : prev;
      }
      return { ...prev, schemaMode: true, schemaModels: readSchemaModels(ctx) };
    });
  }, [applyOverlays, ctx]);

  const [guides, setGuides] = useState<AssistGuide[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [smartRouting, setSmartRouting] = useState(true);
  const [rejection, setRejection] = useState<string | null>(null);
  const rejectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sync from core state. During a drag core doesn't commit, so local snapped
  // positions persist until drag stop.
  useEffect(() => {
    return ctx.canvasState.subscribe((next, prev) => {
      if (next.items !== prev.items || next.selection !== prev.selection) {
        let currentOverlays = overlaysRef.current;
        let changed = false;
        if (next.items !== prev.items) {
          // Collapsed state lives in item metadata and can change without a
          // `folder-container:changed` event (e.g. undo / redo).
          const nextVisible = computeVisibleGraphSafe(ctx);
          if (!visibleGraphsEqual(currentOverlays.visible, nextVisible)) {
            currentOverlays = { ...currentOverlays, visible: nextVisible };
            changed = true;
          }
        }
        if (currentOverlays.schemaMode) {
          const models = readSchemaModels(ctx);
          currentOverlays = { ...currentOverlays, schemaModels: models };
          changed = true;
        }
        if (changed) {
          overlaysRef.current = currentOverlays;
          setOverlays(currentOverlays);
        }
        rebuildNodes(currentOverlays);
      }
    });
  }, [ctx, rebuildNodes]);

  // Lineage highlight (feature-lineage-tracker): dim unrelated nodes/edges.
  useEffect(() => {
    const dispose = ctx.on('lineage:changed', (payload) => {
      const view = buildLineageView(payload as unknown as LineagePayloadLike);
      applyOverlays((prev) => ({ ...prev, lineage: view }));
    });
    return () => {
      dispose();
    };
  }, [ctx, applyOverlays]);

  // Collapsible folder containers (feature-folder-container): hide descendants
  // and proxy cross-boundary relations. Also follows the service arriving or
  // being torn down after this workspace mounted (`internal/service`).
  useEffect(() => {
    const disposeChanged = ctx.on('folder-container:changed', () => {
      refreshContainerOverlays();
    });
    const disposeService = ctx.on('internal/service', (name: string) => {
      if (name === 'folderContainer') {
        refreshContainerOverlays();
      } else if (name === 'fileRelationCard') {
        refreshSchemaOverlays();
      }
    });
    return () => {
      disposeChanged();
      disposeService();
    };
  }, [ctx, refreshContainerOverlays, refreshSchemaOverlays]);

  // Schema cards (feature-file-relation-card): follow mode toggles and model
  // recomputations published through the service. Also attach when the service
  // arrives after mount.
  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    const attach = (): void => {
      unsubscribe?.();
      unsubscribe = null;
      const service = getFileRelationCardService(ctx);
      if (!service) {
        return;
      }
      try {
        unsubscribe = service.subscribe(() => {
          refreshSchemaOverlays();
        });
      } catch {
        unsubscribe = null;
      }
    };
    attach();
    const disposeService = ctx.on('internal/service', (name: string) => {
      if (name === 'fileRelationCard') {
        attach();
        refreshSchemaOverlays();
      }
    });
    return () => {
      disposeService();
      unsubscribe?.();
    };
  }, [ctx, refreshSchemaOverlays]);

  // Schema mode swaps default ports for per-row field handles and collapsed
  // containers hide/show subtrees; ask React Flow to re-measure handle bounds
  // so edges and connections snap to the new handles immediately.
  const handleLayoutKey = useMemo(() => {
    const hidden = Array.from(overlays.visible.hiddenIds).sort().join(',');
    const collapsed = Array.from(overlays.visible.collapsed.keys()).sort().join(',');
    return `${overlays.schemaMode ? 'schema' : 'plain'}|${hidden}|${collapsed}`;
  }, [overlays.schemaMode, overlays.visible]);
  useEffect(() => {
    if (handleLayoutKey.length === 0) {
      return;
    }
    const ids = nodesRef.current.map((node) => node.id);
    if (ids.length > 0) {
      updateNodeInternals(ids);
    }
  }, [handleLayoutKey, updateNodeInternals]);

  // fit-view intent + connection rejection feedback.
  useEffect(() => {
    const disposeFitView = ctx.on('intent:fit-view', ({ padding }) => {
      void fitView({ padding: padding ?? 0.2, duration: 250 });
    });
    const disposeRejected = ctx.on('canvas:connection-rejected', ({ reason }) => {
      setRejection(reason);
      if (rejectionTimerRef.current !== null) {
        clearTimeout(rejectionTimerRef.current);
      }
      rejectionTimerRef.current = setTimeout(() => {
        rejectionTimerRef.current = null;
        setRejection(null);
      }, REJECTION_TOAST_MS);
    });
    return () => {
      disposeFitView();
      disposeRejected();
      if (rejectionTimerRef.current !== null) {
        clearTimeout(rejectionTimerRef.current);
        rejectionTimerRef.current = null;
      }
    };
  }, [ctx, fitView]);

  // Close context menu on unmount.
  useEffect(() => {
    return () => {
      ctx.ui.closeContextMenu();
    };
  }, [ctx]);

  const edges = useMemo(() => {
    const relations = overlays.visible.active
      ? new Map(overlays.visible.relations.map((relation) => [relation.id, relation]))
      : state.relations;
    const base = toFlowEdges(
      relations,
      smartRouting ? undefined : 'smoothstep',
      buildEdgeOverlays(overlays),
    );
    if (!selectedEdgeId) {
      return base;
    }
    return base.map((edge) => (edge.id === selectedEdgeId ? { ...edge, selected: true } : edge));
  }, [state.relations, smartRouting, selectedEdgeId, overlays]);

  const clearGuides = useCallback(() => {
    setGuides((prev) => (prev.length === 0 ? prev : []));
  }, []);

  const handleNodesChange: OnNodesChange<CanvasFlowNode> = useCallback(
    (changes) => {
      const prev = nodesRef.current;
      const positionChanges = changes.getByType('position');
      const draggingChanges = positionChanges.filter(
        (change) => change.dragging === true && change.position !== undefined,
      );

      if (draggingChanges.length > 0) {
        const rawPositions = new Map<string, Point2D>();
        const sizes = new Map<string, SnapSize>();
        const draggedIds = new Set<string>();
        const prevById = new Map(prev.map((n) => [n.id, n]));
        for (const change of draggingChanges) {
          if (!change.position) {
            continue;
          }
          draggedIds.add(change.id);
          rawPositions.set(change.id, change.position);
          const node = prevById.get(change.id);
          if (node) {
            sizes.set(change.id, resolveNodeSize(node));
          }
        }
        const others: SnapRect[] = [];
        for (const node of prev) {
          if (draggedIds.has(node.id)) {
            continue;
          }
          others.push(resolveNodeRect(node));
        }
        const assist = ctx.assist;
        const snap = snapDragPositions({
          rawPositions,
          sizes,
          others,
          computeGuides: (moving, rects, threshold) =>
            assist.computeGuides(moving, rects, threshold),
          threshold: SNAP_THRESHOLD,
        });
        activeDragIdsRef.current = draggedIds;
        const next = changes.applyTo(prev).map((node) => {
          const position = snap.positions.get(node.id);
          if (!position) {
            return node;
          }
          return { ...node, position, dragging: true };
        });
        commitNodes(next);
        setGuides((current) => (guidesEqual(current, snap.guides) ? current : snap.guides));
        return;
      }

      const activeIds = activeDragIdsRef.current;
      const hasDragStopEcho =
        activeIds.size > 0 &&
        positionChanges.some((change) => activeIds.has(change.id) && change.dragging === false);

      if (hasDragStopEcho) {
        // React Flow's trailing `dragging: false` change carries the raw
        // pointer position. Keep the SNAPPED positions already on screen so
        // there's no jump before the core commit re-syncs.
        const prevById = new Map(prev.map((n) => [n.id, n]));
        const applied = changes.applyTo(prev);
        const next = applied.map((node) => {
          if (!activeIds.has(node.id)) {
            return node;
          }
          const before = prevById.get(node.id);
          return {
            ...node,
            position: before ? { ...before.position } : node.position,
            dragging: false,
          };
        });
        const settled = next.map((node) =>
          activeIds.has(node.id) && node.dragging ? { ...node, dragging: false } : node,
        );
        activeDragIdsRef.current = new Set();
        clearGuides();
        commitNodes(settled);
        return;
      }

      commitNodes(changes.applyTo(prev));
    },
    [clearGuides, commitNodes, ctx],
  );

  const handleNodeDragStart: OnNodeDrag<CanvasFlowNode> = useCallback(
    (_event, _node, draggedNodes) => {
      const ids = new Set<string>();
      for (const node of draggedNodes) {
        ids.add(node.id);
      }
      activeDragIdsRef.current = ids;
      setSelectedEdgeId(null);
      clearGuides();
    },
    [clearGuides],
  );

  const handleNodeDragStop: OnNodeDrag<CanvasFlowNode> = useCallback(
    (_event, node, draggedNodes) => {
      activeDragIdsRef.current = new Set();
      clearGuides();
      const rawList = draggedNodes.length > 0 ? draggedNodes : node ? [node] : [];
      if (rawList.length === 0) {
        return;
      }
      const localById = new Map(nodesRef.current.map((n) => [n.id, n]));
      const moves = rawList.map((n) => {
        const local = localById.get(n.id);
        const position = local ? local.position : n.position;
        return { id: n.id, position: { x: position.x, y: position.y } };
      });

      // Compute reparents against the post-drag positions so move + reparent
      // land as ONE undoable graph commit.
      const fresh = ctx.canvasState.getState();
      const moveMap = new Map(moves.map((m) => [m.id, m.position]));
      const moved: MovedNodeSnapshot[] = [];
      for (const move of moves) {
        const item = fresh.items.get(move.id);
        if (!item) {
          continue;
        }
        moved.push({
          id: item.id,
          kind: item.kind,
          position: move.position,
          size: item.size,
          parentGroupId: item.parentGroupId,
        });
      }
      const projectedItems = new Map(fresh.items);
      for (const [id, position] of moveMap) {
        const item = projectedItems.get(id);
        if (item) {
          projectedItems.set(id, { ...item, position });
        }
      }
      const reparents = computeReparents(moved, projectedItems);
      if (reparents.length > 0) {
        const reparentById = new Map(reparents.map((r) => [r.id, r.parentGroupId]));
        ctx.emit('intent:update-items', {
          patches: moves.map((m) =>
            reparentById.has(m.id)
              ? { id: m.id, position: m.position, parentGroupId: reparentById.get(m.id) ?? null }
              : { id: m.id, position: m.position },
          ),
        });
      } else {
        ctx.emit('intent:move-items', { moves });
      }
    },
    [clearGuides, ctx],
  );

  const handleConnect: OnConnect = useCallback(
    (connection) => {
      if (!connection.source || !connection.target) {
        return;
      }
      ctx.emit('intent:connect-items', {
        sourceId: connection.source,
        targetId: connection.target,
        sourceHandle: connection.sourceHandle ?? null,
        targetHandle: connection.targetHandle ?? null,
      });
    },
    [ctx],
  );

  const handleSelectionChange = useCallback(
    ({ nodes: selectedNodes }: OnSelectionChangeParams<CanvasFlowNode>) => {
      const selectedIds = selectedNodes.map((n) => n.id);
      const currentSelection = ctx.canvasState.getState().selection;
      if (selectionSetsEqual(currentSelection, selectedIds)) {
        return;
      }
      ctx.emit('intent:select-items', { ids: selectedIds, additive: false });
    },
    [ctx],
  );

  const handleNodesDelete: OnNodesDelete<CanvasFlowNode> = useCallback(
    (deleted) => {
      if (deleted.length === 0) {
        return;
      }
      ctx.emit('intent:remove-items', {
        ids: deleted.map((n) => n.id),
      });
    },
    [ctx],
  );

  const handleEdgesDelete: OnEdgesDelete<CanvasFlowEdge> = useCallback(
    (deleted) => {
      if (deleted.length === 0) {
        return;
      }
      ctx.emit('intent:remove-relations', { ids: deleted.map((e) => e.id) });
      setSelectedEdgeId((current) =>
        current !== null && deleted.some((e) => e.id === current) ? null : current,
      );
    },
    [ctx],
  );

  const handleEdgeClick: EdgeMouseHandler<CanvasFlowEdge> = useCallback((_event, edge) => {
    setSelectedEdgeId(edge.id);
  }, []);

  const handleNodeClick: NodeMouseHandler<CanvasFlowNode> = useCallback(() => {
    setSelectedEdgeId(null);
  }, []);

  const handleNodeContextMenu: NodeMouseHandler<CanvasFlowNode> = useCallback(
    (event, node) => {
      event.preventDefault();
      const selection = ctx.canvasState.getState().selection;
      const targetIds =
        selection.has(node.id) && selection.size > 1 ? Array.from(selection) : [node.id];
      ctx.ui.openContextMenu({
        x: event.clientX,
        y: event.clientY,
        targetIds,
      });
    },
    [ctx],
  );

  const handlePaneContextMenu = useCallback(
    (event: MouseEvent | React.MouseEvent) => {
      event.preventDefault();
      ctx.ui.openContextMenu({ x: event.clientX, y: event.clientY, targetIds: [] });
    },
    [ctx],
  );

  const handlePaneClick = useCallback(() => {
    ctx.ui.closeContextMenu();
    setSelectedEdgeId(null);
  }, [ctx]);

  const handleMoveStart = useCallback(() => {
    ctx.ui.closeContextMenu();
  }, [ctx]);

  const emitViewportChanged = useCallback(
    (rfViewport: RfViewport) => {
      const rect = containerRef.current?.getBoundingClientRect();
      const width = rect && rect.width > 0 ? rect.width : state.viewport.width;
      const height = rect && rect.height > 0 ? rect.height : state.viewport.height;
      ctx.canvasState.setViewport(toViewport(rfViewport, { width, height }));
    },
    [ctx, state.viewport.height, state.viewport.width],
  );

  const handleMove = useCallback(
    (_event: MouseEvent | TouchEvent | null, rfViewport: RfViewport) => {
      emitViewportChanged(rfViewport);
    },
    [emitViewportChanged],
  );

  const handleMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, rfViewport: RfViewport) => {
      emitViewportChanged(rfViewport);
    },
    [emitViewportChanged],
  );

  const actions = useMemo<WorkspaceActions>(
    () => ({
      insertOnRelation: (relationId, center) => {
        const item = createInsertedNoteItem(center);
        ctx.emit('intent:insert-on-relation', { relationId, item });
      },
      removeRelation: (relationId) => {
        ctx.emit('intent:remove-relations', { ids: [relationId] });
        setSelectedEdgeId((current) => (current === relationId ? null : current));
      },
      setRelationKind: (relationId, kind) => {
        const currentState = ctx.canvasState.getState();
        const existing = currentState.relations.get(relationId);
        if (!existing || existing.kind === kind) {
          return;
        }
        const verdict = ctx.canvasState.validateConnection({
          sourceId: existing.sourceId,
          targetId: existing.targetId,
          kind,
          sourceHandle: existing.sourceHandle ?? null,
          targetHandle: existing.targetHandle ?? null,
        });
        if (verdict !== true) {
          ctx.emit('canvas:connection-rejected', {
            sourceId: existing.sourceId,
            targetId: existing.targetId,
            reason: verdict,
          });
          return;
        }
        const next = Array.from(currentState.relations.values()).map((relation) =>
          relation.id === relationId ? { ...relation, kind } : relation,
        );
        ctx.emit('intent:set-relations', { relations: next });
      },
      duplicateItems: (ids) => {
        ctx.emit('intent:duplicate-items', { ids });
      },
      removeItems: (ids) => {
        ctx.emit('intent:remove-items', { ids });
      },
      expandArchive: handleExpandArchive,
      toggleCollapse: (itemId) => {
        ctx.emit('intent:toggle-folder-collapse', { itemId });
      },
      getRelations: () => Array.from(ctx.canvasState.getState().relations.values()),
    }),
    [ctx, handleExpandArchive],
  );

  return (
    <div className="fl-rf-workspace" ref={containerRef} data-testid="rf-workspace">
      <WorkspaceActionsContext.Provider value={actions}>
        <ReactFlow<CanvasFlowNode, CanvasFlowEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onlyRenderVisibleElements
          onNodesChange={handleNodesChange}
          onNodeDragStart={handleNodeDragStart}
          onNodeDragStop={handleNodeDragStop}
          onNodesDelete={handleNodesDelete}
          onEdgesDelete={handleEdgesDelete}
          onEdgeClick={handleEdgeClick}
          onNodeClick={handleNodeClick}
          onNodeContextMenu={handleNodeContextMenu}
          onPaneContextMenu={handlePaneContextMenu}
          onPaneClick={handlePaneClick}
          onMoveStart={handleMoveStart}
          onConnect={handleConnect}
          onSelectionChange={handleSelectionChange}
          onMove={handleMove}
          onMoveEnd={handleMoveEnd}
          minZoom={0.05}
          maxZoom={8}
          deleteKeyCode={['Backspace', 'Delete']}
          defaultViewport={{
            x: state.viewport.x,
            y: state.viewport.y,
            zoom: state.viewport.zoom,
          }}
          proOptions={{ hideAttribution: true }}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={24}
            size={1}
            color="var(--fl-canvas-dot, #262a34)"
          />
          <Controls />
          <MiniMap
            pannable
            zoomable
            nodeColor="var(--muted-foreground, #3b4254)"
            maskColor="color-mix(in srgb, var(--background, #0c0d10) 72%, transparent)"
          />
          <HelperLines guides={guides} />
          <Panel position="top-right" className="fl-rf-legend nodrag nopan">
            <div className="fl-rf-legend-title">Connections</div>
            {SMART_ROUTING_LEGEND.map(({ kind, routing }) => (
              <div key={kind} className="fl-rf-legend-row" data-relation-kind={kind}>
                <span
                  className="fl-rf-legend-swatch"
                  style={{ background: RELATION_KIND_COLORS[kind] }}
                />
                <span className="fl-rf-legend-kind">{kind}</span>
                <span className="fl-rf-legend-routing">
                  {smartRouting ? routing : 'smoothstep'}
                </span>
              </div>
            ))}
            <button
              type="button"
              className="fl-rf-legend-toggle"
              data-smart-routing={smartRouting ? 'on' : 'off'}
              title="Toggle smart edge routing"
              onClick={() => setSmartRouting((value) => !value)}
            >
              {smartRouting ? 'Smart routing: on' : 'Smart routing: off'}
            </button>
          </Panel>
        </ReactFlow>
      </WorkspaceActionsContext.Provider>
      {rejection ? (
        <div className="fl-rf-rejection" role="status" data-testid="connection-rejected">
          Connection rejected: {rejection}
        </div>
      ) : null}
    </div>
  );
}

export function ReactFlowWorkspace({ ctx }: WorkspaceComponentProps) {
  return (
    <ReactFlowProvider>
      <WorkspaceCanvas ctx={ctx} />
    </ReactFlowProvider>
  );
}

export type { Context };
