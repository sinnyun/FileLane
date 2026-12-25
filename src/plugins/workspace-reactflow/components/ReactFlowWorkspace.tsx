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
import FolderPlusIcon from 'kubai-icons-react/line/icons/folder-plus';
import PlusIcon from 'kubai-icons-react/line/icons/plus';
import SparklesIcon from 'kubai-icons-react/line/icons/sparkles';
import type { Context } from 'cordis';
import type { AssistGuide } from '@core/services/assist.service';
import type { CanvasItem, CanvasRelation, Point2D } from '@shared/domain';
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
import {
  WorkspaceActionsContext,
  type QuickPeekMode,
  type QuickPeekRequest,
  type WorkspaceActions,
} from '../types/workspaceActions';
import { CanvasItemNode } from './CanvasNodes';
import { LightboxModal } from './LightboxModal';
import { getNextLatticeStage, LATTICE_STAGE_TRACKS } from './nodes/helpers';
import { QuickPeekPopover } from './QuickPeekPopover';
import { SideExpandFrame } from './SideExpandFrame';
import { TrackBoardOverlay } from './TrackBoardOverlay';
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
  { kind: 'link', routing: '智能贝塞尔' },
  { kind: 'reference', routing: '智能折线' },
  { kind: 'contains', routing: '平滑阶梯' },
  { kind: 'derived', routing: '正交避障' },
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

function buildNodeOverlays(
  overlays: RenderOverlays,
  relations?: ReadonlyMap<string, CanvasRelation>,
): FlowNodeRenderOptions {
  return {
    lineage: overlays.lineage,
    hiddenIds: overlays.visible.hiddenIds,
    collapsed: overlays.visible.collapsed,
    schemaCards: overlays.schemaMode ? overlays.schemaModels : undefined,
    relations,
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
  const { fitView, screenToFlowPosition } = useReactFlow<CanvasFlowNode, CanvasFlowEdge>();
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
    toFlowNodes(
      state.items,
      state.selection,
      handleExpandArchive,
      buildNodeOverlays(overlays, state.relations),
    ),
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
          buildNodeOverlays(nextOverlays, current.relations),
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
  const [showEdges, setShowEdges] = useState(true);
  const [trackConstraint, setTrackConstraint] = useState(false);
  const [showTrackBoard, setShowTrackBoard] = useState(false);
  const [focusedContainerId, setFocusedContainerId] = useState<string | null>(null);
  const [dropTargetFolderId, setDropTargetFolderId] = useState<string | null>(null);
  const [quickPeek, setQuickPeek] = useState<QuickPeekRequest | null>(null);
  const [sideExpandFolderId, setSideExpandFolderId] = useState<string | null>(null);
  const [lightboxItem, setLightboxItem] = useState<CanvasItem | null>(null);
  const [rejection, setRejection] = useState<string | null>(null);
  const rejectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Escape exits Focus Mode cleanly.
  useEffect(() => {
    if (!focusedContainerId) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFocusedContainerId(null);
        void fitView({ padding: 0.2, duration: 220 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedContainerId, fitView]);

  // Sync from core state. During a drag core doesn't commit, so local snapped
  // positions persist until drag stop.
  useEffect(() => {
    return ctx.canvasState.subscribe((next, prev) => {
      if (
        next.items !== prev.items ||
        next.selection !== prev.selection ||
        next.relations !== prev.relations
      ) {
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
    if (!showEdges) {
      return [];
    }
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
  }, [state.relations, smartRouting, showEdges, selectedEdgeId, overlays]);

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
        // Detect hovered folder target for soft blue halo feedback.
        let hoverFolderId: string | null = null;
        const firstDrag = draggingChanges[0];
        if (firstDrag?.position) {
          const dragNode = prevById.get(firstDrag.id);
          const dragSize = dragNode ? resolveNodeSize(dragNode) : { width: 160, height: 100 };
          const cx = firstDrag.position.x + dragSize.width / 2;
          const cy = firstDrag.position.y + dragSize.height / 2;
          for (const candidate of prev) {
            if (draggedIds.has(candidate.id)) {
              continue;
            }
            if (candidate.data.item.kind !== 'folder' && candidate.data.item.kind !== 'group') {
              continue;
            }
            const rect = resolveNodeRect(candidate);
            if (cx >= rect.x && cx <= rect.x + rect.width && cy >= rect.y && cy <= rect.y + rect.height) {
              hoverFolderId = candidate.id;
              break;
            }
          }
        }
        setDropTargetFolderId((curr) => (curr === hoverFolderId ? curr : hoverFolderId));

        const next = changes.applyTo(prev).map((node) => {
          const position = snap.positions.get(node.id);
          if (!position) {
            return node;
          }
          if (trackConstraint) {
            const laneWidth = 300;
            const snappedX = Math.round(position.x / laneWidth) * laneWidth + 40;
            return { ...node, position: { x: snappedX, y: Math.round(position.y / 20) * 20 }, dragging: true };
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
    [clearGuides, commitNodes, ctx, trackConstraint],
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
      setDropTargetFolderId(null);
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
        const nextRelations = new Map(fresh.relations);
        let relationsChanged = false;
        const moveOps: Array<{ itemId: string; title: string; sourcePath: string; targetDir: string; targetTitle: string }> = [];

        for (const r of reparents) {
          const item = fresh.items.get(r.id);
          if (!item) {
            continue;
          }
          // Remove previous folder `contains` edges pointing to this node.
          for (const [relId, rel] of Array.from(nextRelations.entries())) {
            if (rel.kind === 'contains' && rel.targetId === r.id) {
              const sourceItem = fresh.items.get(rel.sourceId);
              if (sourceItem && (sourceItem.kind === 'folder' || sourceItem.kind === 'group')) {
                nextRelations.delete(relId);
                relationsChanged = true;
              }
            }
          }
          if (r.parentGroupId) {
            const targetFolder = fresh.items.get(r.parentGroupId);
            if (targetFolder) {
              const newRelId = `rel-contains-${targetFolder.id}-${r.id}`;
              nextRelations.set(newRelId, {
                id: newRelId,
                sourceId: targetFolder.id,
                targetId: r.id,
                kind: 'contains',
                label: null,
              });
              relationsChanged = true;
              if (item.sourcePath && targetFolder.sourcePath) {
                moveOps.push({
                  itemId: item.id,
                  title: item.title,
                  sourcePath: item.sourcePath,
                  targetDir: targetFolder.sourcePath,
                  targetTitle: targetFolder.title,
                });
              }
            }
          }
        }

        const patches = moves.map((m) =>
          reparentById.has(m.id)
            ? { id: m.id, position: m.position, parentGroupId: reparentById.get(m.id) ?? null }
            : { id: m.id, position: m.position },
        );
        ctx.canvasState.commitGraph({
          patches,
          ...(relationsChanged ? { relations: nextRelations } : {}),
        });

        // Actually move local files on disk (or update simulated web index) when moved into another folder.
        for (const op of moveOps) {
          void ctx.bridge
            .invoke('fs:move-entry', {
              sourcePath: op.sourcePath,
              targetDir: op.targetDir,
              entryName: op.title,
            })
            .then((res) => {
              if (res.moved) {
                ctx.canvasState.enqueuePatches([{ id: op.itemId, sourcePath: res.newPath }]);
                ctx.canvasState.flush();
                ctx.ui.pushToast(
                  res.simulated
                    ? `已移入「${op.targetTitle}」并切换连线（网页模式已同步路径）`
                    : `已移动「${op.title}」至「${op.targetTitle}」`,
                  'success',
                  2600,
                );
              }
            })
            .catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.ui.pushToast(`移动本地文件失败：${msg}`, 'error', 3400);
            });
        }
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
      updateItemMetadata: (itemId, patch) => {
        const existing = ctx.canvasState.getState().items.get(itemId);
        if (!existing) {
          return;
        }
        const nextMeta = { ...existing.metadata };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === undefined) {
            delete nextMeta[k];
          } else {
            nextMeta[k] = v;
          }
        }
        ctx.canvasState.enqueuePatches([{ id: itemId, metadata: nextMeta }]);
        ctx.canvasState.flush();
      },
      advanceStage: (itemId) => {
        const stateSnap = ctx.canvasState.getState();
        const source = stateSnap.items.get(itemId);
        if (!source) {
          return;
        }
        const currentStage =
          typeof source.metadata.stage === 'string' ? source.metadata.stage : undefined;
        const nextStage = getNextLatticeStage(currentStage);
        if (nextStage === currentStage) {
          ctx.ui.pushToast(`已处于最终阶段「${nextStage}」`, 'info', 1800);
          return;
        }
        const now = Date.now();
        const nextId = `stage-${now}-${Math.floor(Math.random() * 1000)}`;
        const nextItem: CanvasItem = {
          ...source,
          id: nextId,
          position: {
            x: source.position.x + source.size.width + 90,
            y: source.position.y,
          },
          zIndex: source.zIndex + 1,
          metadata: {
            ...source.metadata,
            stage: nextStage,
            promotedFrom: source.id,
          },
        };
        const nextRel: CanvasRelation = {
          id: `rel-stage-${now}`,
          sourceId: source.id,
          targetId: nextId,
          kind: source.kind === 'image' || source.kind === 'file' ? 'derived' : 'link',
          label: nextStage,
        };
        const nextRelations = new Map(stateSnap.relations);
        nextRelations.set(nextRel.id, nextRel);
        ctx.canvasState.commitGraph({ upserts: [nextItem], relations: nextRelations });
        ctx.canvasState.setSelection([nextId], false);
        ctx.ui.pushToast(`已推进至「${nextStage}」并建立连线`, 'success', 2200);
      },
      branchItem: (itemId) => {
        const stateSnap = ctx.canvasState.getState();
        const source = stateSnap.items.get(itemId);
        if (!source) {
          return;
        }
        const now = Date.now();
        const branchId = `branch-${now}-${Math.floor(Math.random() * 1000)}`;
        const branchItem: CanvasItem = {
          ...source,
          id: branchId,
          title: `${source.title} (分支)`,
          position: {
            x: source.position.x + source.size.width + 90,
            y: source.position.y + source.size.height + 40,
          },
          zIndex: source.zIndex + 1,
          metadata: { ...source.metadata, branchedFrom: source.id },
        };
        const branchRel: CanvasRelation = {
          id: `rel-branch-${now}`,
          sourceId: source.id,
          targetId: branchId,
          kind: 'derived',
          label: '分支',
        };
        const nextRelations = new Map(stateSnap.relations);
        nextRelations.set(branchRel.id, branchRel);
        ctx.canvasState.commitGraph({ upserts: [branchItem], relations: nextRelations });
        ctx.canvasState.setSelection([branchId], false);
        ctx.ui.pushToast(`已从「${source.title}」创建分支并建立连线`, 'success', 2200);
      },
      focusContainer: (itemId) => {
        setFocusedContainerId(itemId);
        setQuickPeek(null);
        void fitView({ nodes: [{ id: itemId }], padding: 0.35, duration: 220 });
      },
      exitFocus: () => {
        setFocusedContainerId(null);
        void fitView({ padding: 0.2, duration: 220 });
      },
      focusedContainerId,
      dropTargetFolderId,
      openQuickPeek: (request) => {
        setQuickPeek(request);
      },
      toggleSideExpand: (folderId) => {
        setSideExpandFolderId((prev) => (prev === folderId ? null : folderId));
      },
      openLightbox: (item) => {
        setLightboxItem(item);
      },
      pinRefCard: (sourceFolderId, childItem, worldPos) => {
        const stateSnap = ctx.canvasState.getState();
        const sourceFolder = stateSnap.items.get(sourceFolderId);
        const now = Date.now();
        const refId = `ref-${now}-${Math.floor(Math.random() * 1000)}`;
        const position = worldPos ?? {
          x: (sourceFolder?.position.x ?? 120) + (sourceFolder?.size.width ?? 260) + 96,
          y: (sourceFolder?.position.y ?? 120) + 20,
        };
        const refItem: CanvasItem = {
          ...childItem,
          id: refId,
          parentGroupId: null,
          position,
          size: { width: 176, height: childItem.kind === 'image' ? 124 : 78 },
          zIndex: (sourceFolder?.zIndex ?? 0) + 2,
          metadata: {
            ...childItem.metadata,
            isRef: true,
            refOf: childItem.id,
            refSourceFolder: sourceFolderId,
          },
        };
        const nextRelations = new Map(stateSnap.relations);
        const relId = `rel-ref-${now}`;
        nextRelations.set(relId, {
          id: relId,
          sourceId: sourceFolderId,
          targetId: refId,
          kind: 'reference',
          label: '引用',
        });
        ctx.canvasState.commitGraph({ upserts: [refItem], relations: nextRelations });
        ctx.canvasState.setSelection([refId], false);
        ctx.ui.pushToast(`已创建「${childItem.title}」独立引用卡（保留原文件）`, 'success', 2400);
      },
      getChildItems: (folderId) => {
        const items = ctx.canvasState.getState().items;
        const result: CanvasItem[] = [];
        for (const it of items.values()) {
          if (it.parentGroupId === folderId) {
            result.push(it);
          }
        }
        return result;
      },
      getRelations: () => Array.from(ctx.canvasState.getState().relations.values()),
    }),
    [ctx, dropTargetFolderId, fitView, focusedContainerId, handleExpandArchive],
  );

  const handleLoadDemo = useCallback(() => {
    const now = Date.now();
    const demoItems: CanvasItem[] = [
      {
        id: `demo-note-${now}`,
        kind: 'note',
        title: '设计需求说明.md',
        sourcePath: '/projects/campaign/brief.md',
        archiveSource: null,
        mimeType: 'text/markdown',
        position: { x: 80, y: 160 },
        size: { width: 220, height: 120 },
        rotation: 0,
        zIndex: 1,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {
          manual: true,
          stage: '01 设计主题',
          tags: '主视觉, 风格',
          content: '双击即可直接编辑这段设计说明，支持 Ctrl+Enter 保存与字数统计。右上角折角文档卡遵循 Lattice 规范。',
        },
      },
      {
        id: `demo-folder-${now}`,
        kind: 'folder',
        title: '视觉参考资料',
        sourcePath: '/projects/campaign/refs',
        archiveSource: null,
        mimeType: null,
        position: { x: 370, y: 110 },
        size: { width: 320, height: 210 },
        rotation: 0,
        zIndex: 0,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { manual: true, stage: '02 延展设计', collapsed: true },
      },
      {
        id: `demo-child-1-${now}`,
        kind: 'image',
        title: '主视觉-定稿.png',
        sourcePath: '/projects/campaign/refs/hero.png',
        archiveSource: null,
        mimeType: 'image/png',
        position: { x: 390, y: 360 },
        size: { width: 180, height: 120 },
        rotation: 0,
        zIndex: 1,
        parentGroupId: `demo-folder-${now}`,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { manual: true },
      },
      {
        id: `demo-child-2-${now}`,
        kind: 'image',
        title: '宣传海报.jpg',
        sourcePath: '/projects/campaign/refs/poster.jpg',
        archiveSource: null,
        mimeType: 'image/jpeg',
        position: { x: 590, y: 360 },
        size: { width: 180, height: 120 },
        rotation: 0,
        zIndex: 1,
        parentGroupId: `demo-folder-${now}`,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { manual: true },
      },
      {
        id: `demo-child-3-${now}`,
        kind: 'file',
        title: '场地CAD.dwg',
        sourcePath: '/projects/campaign/refs/plan.dwg',
        archiveSource: null,
        mimeType: null,
        position: { x: 790, y: 360 },
        size: { width: 180, height: 120 },
        rotation: 0,
        zIndex: 1,
        parentGroupId: `demo-folder-${now}`,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { manual: true },
      },
      {
        id: `demo-file-${now}`,
        kind: 'file',
        title: '主视觉源稿.psd',
        sourcePath: '/projects/campaign/hero.psd',
        archiveSource: null,
        mimeType: 'image/vnd.adobe.photoshop',
        position: { x: 770, y: 160 },
        size: { width: 210, height: 110 },
        rotation: 0,
        zIndex: 2,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {
          manual: true,
          stage: '03 制作文件',
          layers: '背景, 主体, 标题',
          refs: 'moodboard.png',
          export: 'png, webp',
        },
      },
      {
        id: `demo-pdf-${now}`,
        kind: 'file',
        title: '印前终稿.pdf',
        sourcePath: '/projects/campaign/final.pdf',
        archiveSource: null,
        mimeType: 'application/pdf',
        position: { x: 1060, y: 160 },
        size: { width: 200, height: 110 },
        rotation: 0,
        zIndex: 3,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { manual: true, stage: '04 下单文件', tags: '印前, v1' },
      },
      {
        id: `demo-vstack-${now}`,
        kind: 'file',
        title: '主视觉_合并版本.psd',
        sourcePath: '/projects/campaign/hero_merged.psd',
        archiveSource: null,
        mimeType: 'image/vnd.adobe.photoshop',
        position: { x: 770, y: 310 },
        size: { width: 210, height: 150 },
        rotation: 0,
        zIndex: 3,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {
          manual: true,
          stage: '03 制作文件',
          cardType: 'version-stack',
          activeVersionId: 'v3',
          versions: JSON.stringify([
            { id: 'v3', label: 'v3 · 终稿', timestamp: '14:20', ext: 'psd', color: '#004369' },
            { id: 'v2', label: 'v2 · 灯光调整', timestamp: '昨天 19:05', ext: 'psd', color: '#1b6e4b' },
            { id: 'v1', label: 'v1 · 初版线稿', timestamp: '12-12 10:30', ext: 'psd', color: '#5d5b7d' },
          ]),
        },
      },
      {
        id: `demo-swatch-${now}`,
        kind: 'file',
        title: '品牌色板.ase',
        sourcePath: '/projects/campaign/brand.ase',
        archiveSource: null,
        mimeType: null,
        position: { x: 80, y: 310 },
        size: { width: 220, height: 120 },
        rotation: 0,
        zIndex: 2,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {
          manual: true,
          stage: '01 设计主题',
          cardType: 'swatch',
          swatches: JSON.stringify([
            { hex: '#004369', name: '深海蓝' },
            { hex: '#005B8D', name: '海湾蓝' },
            { hex: '#1B6E4B', name: '翠绿' },
            { hex: '#8E4E0C', name: '琥珀' },
          ]),
        },
      },
      {
        id: `demo-audio-${now}`,
        kind: 'file',
        title: '入场音效.wav',
        sourcePath: '/projects/campaign/intro.wav',
        archiveSource: null,
        mimeType: 'audio/wav',
        position: { x: 370, y: 360 },
        size: { width: 280, height: 74 },
        rotation: 0,
        zIndex: 2,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: {
          manual: true,
          stage: '02 延展设计',
          cardType: 'audio',
          durationSec: 28,
        },
      },
      {
        id: `demo-subfolder-${now}`,
        kind: 'folder',
        title: '延展规范',
        sourcePath: '/projects/campaign/refs/spec',
        archiveSource: null,
        mimeType: null,
        position: { x: 390, y: 500 },
        size: { width: 180, height: 90 },
        rotation: 0,
        zIndex: 1,
        parentGroupId: `demo-folder-${now}`,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { manual: true },
      },
    ];
    const demoRelations: CanvasRelation[] = [
      {
        id: `demo-rel-1-${now}`,
        sourceId: demoItems[0]!.id,
        targetId: demoItems[1]!.id,
        kind: 'reference',
        label: '02 延展设计',
      },
      {
        id: `demo-rel-2-${now}`,
        sourceId: demoItems[1]!.id,
        targetId: demoItems[5]!.id,
        kind: 'contains',
        label: '03 制作文件',
      },
      {
        id: `demo-rel-3-${now}`,
        sourceId: demoItems[5]!.id,
        targetId: demoItems[6]!.id,
        kind: 'derived',
        label: '04 下单文件',
      },
    ];
    ctx.canvasState.setWorkspaceMeta('Lattice 示例画布', '/projects/campaign');
    ctx.canvasState.commitGraph({
      upserts: demoItems,
      relations: new Map(demoRelations.map((rel) => [rel.id, rel])),
    });
    ctx.canvasState.setSelection([demoItems[5]!.id], false);
    ctx.ui.pushToast('已加载 Lattice 示例画布：可切换文件夹视图或双击编辑文档卡', 'success', 3200);
    window.setTimeout(() => {
      void fitView({ padding: 0.22, duration: 300 });
    }, 60);
  }, [ctx, fitView]);

  const handleQuickAdd = useCallback(
    (kind: 'folder' | 'note') => {
      const now = Date.now();
      const index = ctx.canvasState.getState().items.size;
      const item: CanvasItem = {
        id: `${kind}-${now}`,
        kind,
        title: kind === 'folder' ? '新文件夹' : '新笔记',
        sourcePath: null,
        archiveSource: null,
        mimeType: kind === 'note' ? 'text/markdown' : null,
        position: { x: 140 + (index % 4) * 230, y: 120 + Math.floor(index / 4) * 140 },
        size: { width: kind === 'folder' ? 210 : 180, height: kind === 'folder' ? 120 : 100 },
        rotation: 0,
        zIndex: index,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { manual: true },
      };
      ctx.canvasState.enqueueUpserts([item]);
      ctx.canvasState.flush();
      ctx.canvasState.setSelection([item.id], false);
      ctx.ui.pushToast(kind === 'folder' ? '已新建文件夹容器' : '已新建笔记节点', 'success', 1800);
    },
    [ctx],
  );

  const handleWorkspaceDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes('application/x-filelane-child')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    }
  }, []);

  const handleWorkspaceDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const raw = event.dataTransfer.getData('application/x-filelane-child');
      if (!raw) {
        return;
      }
      event.preventDefault();
      let payload: { childId: string; sourceFolderId: string; createRef?: boolean };
      try {
        payload = JSON.parse(raw) as { childId: string; sourceFolderId: string; createRef?: boolean };
      } catch {
        return;
      }
      const fresh = ctx.canvasState.getState();
      const child = fresh.items.get(payload.childId);
      const sourceFolder = fresh.items.get(payload.sourceFolderId);
      if (!child || !sourceFolder) {
        return;
      }
      const worldPos = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const dropPos = {
        x: Math.round(worldPos.x - child.size.width / 2),
        y: Math.round(worldPos.y - child.size.height / 2),
      };

      // Lattice IndependentRefCard: keep original file in folder and place a lightweight ref card.
      if (payload.createRef) {
        actions.pinRefCard(sourceFolder.id, child, dropPos);
        if (focusedContainerId === sourceFolder.id) {
          setFocusedContainerId(null);
        }
        return;
      }

      const nextRelations = new Map(fresh.relations);
      for (const [relId, rel] of Array.from(nextRelations.entries())) {
        if (rel.kind === 'contains' && rel.targetId === child.id) {
          nextRelations.delete(relId);
        }
      }
      const newRelId = `rel-contains-${sourceFolder.id}-${child.id}`;
      nextRelations.set(newRelId, {
        id: newRelId,
        sourceId: sourceFolder.id,
        targetId: child.id,
        kind: 'contains',
        label: null,
      });

      ctx.canvasState.commitGraph({
        patches: [
          {
            id: child.id,
            position: dropPos,
            parentGroupId: null,
            zIndex: Math.max(child.zIndex, sourceFolder.zIndex + 1),
          },
        ],
        relations: nextRelations,
      });
      ctx.canvasState.setSelection([child.id], false);
      ctx.ui.pushToast(`已将「${child.title}」拖出到画布并连接「${sourceFolder.title}」`, 'success', 2400);
    },
    [actions, ctx, focusedContainerId, screenToFlowPosition],
  );

  return (
    <div
      className="fl-rf-workspace"
      ref={containerRef}
      data-testid="rf-workspace"
      onDragOver={handleWorkspaceDragOver}
      onDrop={handleWorkspaceDrop}
    >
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
          <Panel position="bottom-left" className="fl-rf-quick-bar nodrag nopan">
            <button
              type="button"
              className={showEdges ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
              title="切换关联线显隐"
              onClick={() => setShowEdges((v) => !v)}
            >
              关联线
            </button>
            <button
              type="button"
              className={trackConstraint ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
              title="开启后拖拽卡片会磁吸对齐到轨道列"
              onClick={() => setTrackConstraint((v) => !v)}
            >
              轨道约束
            </button>
            <button
              type="button"
              className={showTrackBoard ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
              title="切换 6 阶段统一轨道视图"
              onClick={() => setShowTrackBoard((v) => !v)}
            >
              6 阶段轨道
            </button>
          </Panel>
          {focusedContainerId ? (
            <Panel position="top-center" className="fl-rf-focus-banner nodrag nopan">
              <span>
                正在聚焦：<strong>{state.items.get(focusedContainerId)?.title ?? focusedContainerId}</strong>
              </span>
              <button
                type="button"
                className="fl-rf-focus-exit"
                onClick={() => actions.exitFocus()}
              >
                退出聚焦 (Esc)
              </button>
            </Panel>
          ) : null}
          <Panel position="top-right" className="fl-rf-legend nodrag nopan">
            <div className="fl-rf-legend-title">连线</div>
            {SMART_ROUTING_LEGEND.map(({ kind, routing }) => (
              <div key={kind} className="fl-rf-legend-row" data-relation-kind={kind}>
                <span
                  className="fl-rf-legend-swatch"
                  style={{ background: RELATION_KIND_COLORS[kind] }}
                />
                <span className="fl-rf-legend-kind">{kind}</span>
                <span className="fl-rf-legend-routing">
                  {smartRouting ? routing : '平滑阶梯'}
                </span>
              </div>
            ))}
            <button
              type="button"
              className="fl-rf-legend-toggle"
              data-smart-routing={smartRouting ? 'on' : 'off'}
              title="切换智能连线路由"
              onClick={() => setSmartRouting((value) => !value)}
            >
              {smartRouting ? '智能路由：开启' : '智能路由：关闭'}
            </button>
          </Panel>
        </ReactFlow>
      </WorkspaceActionsContext.Provider>
      {state.items.size === 0 ? (
        <div
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6"
          data-testid="canvas-empty-guide"
        >
          <div className="pointer-events-auto flex w-[min(420px,92vw)] flex-col items-center gap-3 rounded-2xl border border-border bg-card/90 p-6 text-center shadow-2xl backdrop-blur-md">
            <div
              className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary"
              style={{ animation: 'fl-float-slow 4.5s ease-in-out infinite' }}
            >
              <SparklesIcon size={24} />
            </div>
            <div className="flex flex-col gap-1">
              <h2 className="m-0 text-base font-semibold text-foreground">开始搭建你的空间画布</h2>
              <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                添加文件夹与节点，拖拽圆点即可建立关系连线；按 <kbd className="rounded border border-border bg-popover px-1 py-0.5 font-mono text-[10px]">Ctrl+K</kbd> 搜索，按 <kbd className="rounded border border-border bg-popover px-1 py-0.5 font-mono text-[10px]">Space</kbd> 预览。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button type="button" className="fl-btn fl-btn-primary" onClick={handleLoadDemo}>
                <SparklesIcon size={14} />
                加载示例画布
              </button>
              <button type="button" className="fl-btn" onClick={() => handleQuickAdd('folder')}>
                <FolderPlusIcon size={14} />
                快速建文件夹
              </button>
              <button type="button" className="fl-btn" onClick={() => handleQuickAdd('note')}>
                <PlusIcon size={14} />
                新建笔记
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {showTrackBoard ? (
        <TrackBoardOverlay
          items={state.items}
          relations={state.relations}
          onClose={() => setShowTrackBoard(false)}
          onAddToTrack={(stage) => {
            const now = Date.now();
            const item: CanvasItem = {
              id: `track-item-${now}`,
              kind: 'note',
              title: `新文件_${stage.slice(0, 2)}.md`,
              sourcePath: null,
              archiveSource: null,
              mimeType: 'text/markdown',
              position: { x: 120 + LATTICE_STAGE_TRACKS.indexOf(stage) * 260, y: 140 },
              size: { width: 200, height: 110 },
              rotation: 0,
              zIndex: state.items.size + 1,
              parentGroupId: null,
              displayUrl: null,
              loadedLod: 'lod0',
              metadata: { manual: true, stage, content: '双击编辑内容…' },
            };
            ctx.canvasState.enqueueUpserts([item]);
            ctx.canvasState.flush();
            ctx.ui.pushToast(`已新建到「${stage}」`, 'success', 1800);
          }}
          onAdvanceStage={(id) => actions.advanceStage(id)}
          onBranchItem={(id) => actions.branchItem(id)}
          onRemoveItem={(id) => actions.removeItems([id])}
          onSelectItem={(id) => ctx.canvasState.setSelection([id], false)}
          onOpenQuickPeek={(itemId, mode, anchorX, anchorY) =>
            setQuickPeek({ itemId, mode, anchorX, anchorY })
          }
        />
      ) : null}

      {quickPeek && state.items.get(quickPeek.itemId) ? (
        <QuickPeekPopover
          item={state.items.get(quickPeek.itemId)!}
          mode={quickPeek.mode}
          anchorX={quickPeek.anchorX}
          anchorY={quickPeek.anchorY}
          childrenItems={actions.getChildItems(quickPeek.itemId)}
          onClose={() => setQuickPeek(null)}
          onModeChange={(nextMode: QuickPeekMode) =>
            setQuickPeek((prev) => (prev ? { ...prev, mode: nextMode } : null))
          }
          onSelectVersion={(itemId, versionId) => {
            actions.updateItemMetadata(itemId, { activeVersionId: versionId });
            ctx.ui.pushToast(`已切换封面版本：${versionId}`, 'success', 1600);
          }}
          onPinRef={(sourceFolderId, child) => actions.pinRefCard(sourceFolderId, child)}
          onOpenLightbox={(child) => setLightboxItem(child)}
        />
      ) : null}

      {sideExpandFolderId && state.items.get(sideExpandFolderId) ? (
        <SideExpandFrame
          folder={state.items.get(sideExpandFolderId)!}
          childrenItems={actions.getChildItems(sideExpandFolderId)}
          onClose={() => setSideExpandFolderId(null)}
          onPinRef={(sourceFolderId, child) => actions.pinRefCard(sourceFolderId, child)}
          onOpenLightbox={(child) => setLightboxItem(child)}
        />
      ) : null}

      {lightboxItem ? (
        <LightboxModal item={lightboxItem} onClose={() => setLightboxItem(null)} />
      ) : null}

      {rejection ? (
        <div className="fl-rf-rejection" role="status" data-testid="connection-rejected">
          连接被拒绝：{rejection}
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
