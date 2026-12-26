import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useUpdateNodeInternals,
  type EdgeMouseHandler,
  type NodeMouseHandler,
  type OnConnectEnd,
  type OnConnectStart,
  type OnEdgesDelete,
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
import type { CanvasItem, CanvasRelation, CanvasRelationKind, LODLevel } from '@shared/domain';
import type { WorkspaceComponentProps } from '@core/services/workspace.service';
import {
  toFlowEdges,
  toFlowNodes,
  toViewport,
  withPreservedMeasured,
} from '../logic/converters';
import { RELATION_KIND_COLORS } from '../logic/edgeMeta';
import { buildLineageView, type LineagePayloadLike } from '../logic/lineage';
import {
  getFileRelationCardService,
  getFolderContainerService,
} from '../logic/services';
import {
  computeCanvasSwimlaneFrame,
  computeNextLaneSlot,
  computeSwimlaneArrangePatches,
  type SwimlaneColumnRect,
  type SwimlaneFrameLayout,
} from '../logic/swimlanes';
import { visibleGraphsEqual } from '../logic/visibility';
import {
  INTERACTION_PROFILES,
  buildWireDroppedItem,
  getInteractionProfile,
  loadSavedProfileId,
  saveProfileId,
  type InteractionProfileId,
  type WireDropCandidate,
} from '../logic/profile';
import type { CanvasFlowEdge, CanvasFlowNode } from '../types';
import {
  WorkspaceActionsContext,
  type QuickPeekMode,
  type QuickPeekRequest,
} from '../types/workspaceActions';
import { NodeKindIcon } from './CanvasNodes';
import { CanvasSwimlaneLayer } from './CanvasSwimlaneLayer';
import { BottomLineagePanel } from './BottomLineagePanel';
import { LightboxModal } from './LightboxModal';
import { QuickPeekPopover } from './QuickPeekPopover';
import { SideExpandFrame } from './SideExpandFrame';
import { WireDropPopup, type PendingWireDrop } from './WireDropPopup';
import './ReactFlowNodes.css';
import './ReactFlowWorkspace.css';
import './ReactFlowOverlays.css';
import './ReactFlowFeatures.css';
import { useCanvasDragSync, type DragSnapCache } from './useCanvasDragSync';
import { useWorkspaceActions } from './useWorkspaceActions';
import { HelperLines } from './HelperLines';
import {
  EDGE_TYPES,
  NODE_TYPES,
  REJECTION_TOAST_MS,
  SMART_ROUTING_LEGEND,
  buildEdgeOverlays,
  buildNodeOverlays,
  computeVisibleGraphSafe,
  createLazyThumbStore,
  listDirectChildItems,
  readOverlays,
  readSchemaModels,
  selectionSetsEqual,
  type ChildDragGhostState,
  type LazyThumbStore,
  type OverlayUpdater,
  type RenderOverlays,
} from './workspaceHelpers';

function WorkspaceCanvas({ ctx }: WorkspaceComponentProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { fitView, fitBounds, screenToFlowPosition } = useReactFlow<CanvasFlowNode, CanvasFlowEdge>();
  const updateNodeInternals = useUpdateNodeInternals();

  const subscribe = useCallback(
    (onStoreChange: () => void) => ctx.canvasState.subscribeNonViewport(onStoreChange),
    [ctx],
  );
  const getSnapshot = useCallback(() => ctx.canvasState.getNonViewportState(), [ctx]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  // Per-workspace lazy thumbnail store for indexed folder entries that are NOT
  // materialized as CanvasItems. Updating this store never mutates CanvasState.items.
  const [lazyThumbStore] = useState<LazyThumbStore>(() => createLazyThumbStore());

  useEffect(() => {
    const dispose = ctx.on('thumb:batch-ready', ({ items }) => {
      if (items.length === 0) {
        return;
      }
      const currentItems = ctx.canvasState.getState().items;
      const batch: Array<{
        id: string;
        url: string;
        lodLevel: LODLevel;
        sourcePath?: string | null;
      }> = [];
      for (const ready of items) {
        const url = ready.cachePath
          ? ctx.bridge.toAssetUrl(ready.cachePath)
          : (ready.assetUrl ?? '');
        if (url) {
          batch.push({
            id: ready.id,
            url,
            lodLevel: ready.lodLevel,
            sourcePath: currentItems.get(ready.id)?.sourcePath ?? null,
          });
        }
      }
      if (batch.length > 0) {
        lazyThumbStore.ingest(batch);
      }
    });
    return () => {
      dispose();
    };
  }, [ctx, lazyThumbStore]);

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
  const dragSnapCacheRef = useRef<DragSnapCache | null>(null);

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
  const [profileId, setProfileId] = useState<InteractionProfileId>(() => loadSavedProfileId());
  const activeProfile = useMemo(() => getInteractionProfile(profileId), [profileId]);
  const [smartRouting, setSmartRouting] = useState(() => getInteractionProfile(loadSavedProfileId()).smartRoutingDefault);
  const [showEdges, setShowEdges] = useState(() => getInteractionProfile(loadSavedProfileId()).showEdgesDefault);
  const [trackConstraint, setTrackConstraint] = useState(false);
  const [pendingWireDrop, setPendingWireDrop] = useState<PendingWireDrop | null>(null);
  const connectingStartRef = useRef<{
    nodeId: string;
    handleId: string | null;
    handleType: 'source' | 'target';
  } | null>(null);
  const [showBottomLineage, setShowBottomLineage] = useState(false);
  const [bottomLineageHeight, setBottomLineageHeight] = useState(250);
  const [pinnedLineageCenterId, setPinnedLineageCenterId] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [showSwimlanes, setShowSwimlanes] = useState(false);
  const [swimlaneColumns, setSwimlaneColumns] = useState<Record<string, 1 | 2>>({});
  const [focusedSwimlaneStage, setFocusedSwimlaneStage] = useState<string | null>(null);
  const [hoveredSwimlaneStage, setHoveredSwimlaneStage] = useState<string | null>(null);
  const [focusedContainerId, setFocusedContainerId] = useState<string | null>(null);
  const [dropTargetFolderId, setDropTargetFolderId] = useState<string | null>(null);
  const [quickPeek, setQuickPeek] = useState<QuickPeekRequest | null>(null);
  const [sideExpandFolderId, setSideExpandFolderId] = useState<string | null>(null);
  const [lightboxItem, setLightboxItem] = useState<CanvasItem | null>(null);
  const [childDragGhost, setChildDragGhost] = useState<ChildDragGhostState | null>(null);
  const childDragCleanupRef = useRef<(() => void) | null>(null);
  const [rejection, setRejection] = useState<string | null>(null);
  const rejectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      childDragCleanupRef.current?.();
      childDragCleanupRef.current = null;
    };
  }, []);

  const swimlaneFrame = useMemo<SwimlaneFrameLayout | null>(
    () => (showSwimlanes ? computeCanvasSwimlaneFrame(state.items, swimlaneColumns) : null),
    [showSwimlanes, state.items, swimlaneColumns],
  );
  const swimlaneFrameRef = useRef<SwimlaneFrameLayout | null>(swimlaneFrame);
  useEffect(() => {
    swimlaneFrameRef.current = swimlaneFrame;
  }, [swimlaneFrame]);

  // Sync initial profile's defaultRelationKind into core state once mounted (only when changed).
  useEffect(() => {
    if (ctx.canvasState.getState().defaultRelationKind !== activeProfile.defaultRelationKind) {
      ctx.canvasState.setDefaultRelationKind(activeProfile.defaultRelationKind);
    }
  }, [activeProfile.defaultRelationKind, ctx]);

  const handleSelectProfile = useCallback(
    (nextId: InteractionProfileId) => {
      const next = getInteractionProfile(nextId);
      setProfileId(nextId);
      saveProfileId(nextId);
      setSmartRouting(next.smartRoutingDefault);
      setShowEdges(next.showEdgesDefault);
      ctx.canvasState.setDefaultRelationKind(next.defaultRelationKind);
      ctx.ui.pushToast(`已切换交互预设：${next.label}（默认连线 ${next.defaultRelationKind}）`, 'info', 1800);
    },
    [ctx],
  );

  // Sync bottom panel inset CSS var so shell overlays (e.g. LOD badge) clear the bottom lineage panel.
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const inset = showBottomLineage ? `${bottomLineageHeight}px` : '0px';
    document.documentElement.style.setProperty('--fl-bottom-panel-inset', inset);
    return () => {
      document.documentElement.style.setProperty('--fl-bottom-panel-inset', '0px');
    };
  }, [bottomLineageHeight, showBottomLineage]);

  // Escape exits Focus Mode cleanly.
  useEffect(() => {
    if (!focusedContainerId && !focusedSwimlaneStage) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFocusedContainerId(null);
        setFocusedSwimlaneStage(null);
        void fitView({ padding: 0.2, duration: 220 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedContainerId, focusedSwimlaneStage, fitView]);

  // Sync from core state. During a drag core doesn't commit, so local snapped
  // positions persist until drag stop.
  useEffect(() => {
    return ctx.canvasState.subscribeNonViewport((next, prev) => {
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
      applyOverlays((prev) => {
        if (!prev.lineage.active && !view.active) {
          return prev;
        }
        return { ...prev, lineage: view };
      });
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
  const prevLayoutKeyRef = useRef<string>(handleLayoutKey);
  useEffect(() => {
    if (prevLayoutKeyRef.current === handleLayoutKey) {
      return;
    }
    prevLayoutKeyRef.current = handleLayoutKey;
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
    const forceEdgeType = smartRouting
      ? (activeProfile.edgeRoutingOverride ?? undefined)
      : 'smoothstep';
    const base = toFlowEdges(
      relations,
      forceEdgeType,
      buildEdgeOverlays(overlays),
    );
    if (!selectedEdgeId) {
      return base;
    }
    return base.map((edge) => (edge.id === selectedEdgeId ? { ...edge, selected: true } : edge));
  }, [activeProfile.edgeRoutingOverride, state.relations, smartRouting, showEdges, selectedEdgeId, overlays]);

  const { handleNodesChange, handleNodeDragStart, handleNodeDragStop, handleConnect } =
    useCanvasDragSync({
      ctx,
      nodesRef,
      activeDragIdsRef,
      dragSnapCacheRef,
      swimlaneFrameRef,
      trackConstraint,
      commitNodes,
      setGuides,
      setSelectedEdgeId,
      setDropTargetFolderId,
      setHoveredSwimlaneStage,
    });

  const handleConnectStart: OnConnectStart = useCallback((_event, params) => {
    if (!params.nodeId) {
      connectingStartRef.current = null;
      return;
    }
    connectingStartRef.current = {
      nodeId: params.nodeId,
      handleId: params.handleId ?? null,
      handleType: params.handleType === 'target' ? 'target' : 'source',
    };
  }, []);

  const handleConnectEnd: OnConnectEnd = useCallback(
    (event, connectionState) => {
      const origin = connectingStartRef.current;
      connectingStartRef.current = null;
      if (!origin || !activeProfile.wireDropMenuEnabled || connectionState.isValid) {
        return;
      }
      let clientX: number;
      let clientY: number;
      if ('changedTouches' in event && event.changedTouches.length > 0) {
        const touch = event.changedTouches[0]!;
        clientX = touch.clientX;
        clientY = touch.clientY;
      } else if ('clientX' in event && 'clientY' in event) {
        clientX = event.clientX;
        clientY = event.clientY;
      } else {
        return;
      }
      const flowPos = screenToFlowPosition({ x: clientX, y: clientY });
      const rawRect = containerRef.current?.getBoundingClientRect();
      setPendingWireDrop({
        sourceNodeId: origin.nodeId,
        sourceHandle: origin.handleId,
        handleType: origin.handleType,
        screenPos: { x: clientX, y: clientY },
        flowPos,
        stageRect: rawRect
          ? {
              left: rawRect.left,
              top: rawRect.top,
              right: rawRect.right,
              bottom: rawRect.bottom,
            }
          : null,
      });
    },
    [activeProfile.wireDropMenuEnabled, screenToFlowPosition],
  );

  const handleSelectWireCandidate = useCallback(
    (candidate: WireDropCandidate) => {
      if (!pendingWireDrop) {
        return;
      }
      const stateSnap = ctx.canvasState.getState();
      const anchorItem = stateSnap.items.get(pendingWireDrop.sourceNodeId);
      if (!anchorItem) {
        setPendingWireDrop(null);
        return;
      }
      const newItem = buildWireDroppedItem(
        candidate,
        pendingWireDrop.flowPos,
        Math.max(1, stateSnap.items.size + 1),
      );
      const isFromSource = pendingWireDrop.handleType === 'source';
      const relation: CanvasRelation = {
        id: `rel-wire-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        sourceId: isFromSource ? pendingWireDrop.sourceNodeId : newItem.id,
        targetId: isFromSource ? newItem.id : pendingWireDrop.sourceNodeId,
        kind: activeProfile.defaultRelationKind,
        label: null,
        sourceHandle: isFromSource ? pendingWireDrop.sourceHandle : null,
        targetHandle: isFromSource ? null : pendingWireDrop.sourceHandle,
      };
      const nextRelations = new Map(stateSnap.relations);
      nextRelations.set(relation.id, relation);
      // Commit node + edge in a single undoable transaction.
      ctx.canvasState.commitGraph({ upserts: [newItem], relations: nextRelations });
      ctx.canvasState.setSelection([newItem.id], false);
      setPendingWireDrop(null);
      ctx.ui.pushToast(`已创建「${candidate.label}」并建立 ${relation.kind} 连线`, 'success', 1800);
    },
    [activeProfile.defaultRelationKind, ctx, pendingWireDrop],
  );

  const handleLocateItem = useCallback(
    (id: string) => {
      ctx.canvasState.setSelection([id], false);
      void fitView({ nodes: [{ id }], padding: 0.4, duration: 240 });
    },
    [ctx, fitView],
  );

  const handleUpdateRelationMeta = useCallback(
    (relationId: string, patch: { kind?: CanvasRelationKind; label?: string | null }) => {
      const current = Array.from(ctx.canvasState.getState().relations.values());
      const next = current.map((rel) =>
        rel.id === relationId
          ? {
              ...rel,
              ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
              ...(patch.label !== undefined ? { label: patch.label } : {}),
            }
          : rel,
      );
      ctx.emit('intent:set-relations', { relations: next });
    },
    [ctx],
  );

  const handleCreateTypedRelation = useCallback(
    (sourceId: string, targetId: string, kind: CanvasRelationKind) => {
      const stateSnap = ctx.canvasState.getState();
      if (!stateSnap.items.has(sourceId) || !stateSnap.items.has(targetId) || sourceId === targetId) {
        return;
      }
      const nextRelations = new Map(stateSnap.relations);
      const id = `rel-cmp-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      nextRelations.set(id, { id, sourceId, targetId, kind, label: null });
      ctx.canvasState.commitGraph({ relations: nextRelations });
      ctx.ui.pushToast(`已建立 ${kind} 正式关系`, 'success', 1800);
    },
    [ctx],
  );

  const handleAddCompare = useCallback((id: string) => {
    setCompareIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  const handleRemoveCompare = useCallback((id: string) => {
    setCompareIds((prev) => prev.filter((item) => item !== id));
  }, []);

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
        targetKind: 'node',
      });
    },
    [ctx],
  );

  const handleEdgeContextMenu: EdgeMouseHandler<CanvasFlowEdge> = useCallback(
    (event, edge) => {
      event.preventDefault();
      setSelectedEdgeId(edge.id);
      ctx.ui.openContextMenu({
        x: event.clientX,
        y: event.clientY,
        targetIds: [],
        targetKind: 'edge',
        edgeId: edge.id,
      });
    },
    [ctx],
  );

  const handlePaneContextMenu = useCallback(
    (event: MouseEvent | React.MouseEvent) => {
      event.preventDefault();
      ctx.ui.openContextMenu({
        x: event.clientX,
        y: event.clientY,
        targetIds: [],
        targetKind: 'canvas',
      });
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

  const moveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingMoveVpRef = useRef<RfViewport | null>(null);
  const lastMoveCommitMsRef = useRef<number>(0);

  const emitViewportChanged = useCallback(
    (rfViewport: RfViewport) => {
      const rect = containerRef.current?.getBoundingClientRect();
      const currentVp = ctx.canvasState.getState().viewport;
      const width = rect && rect.width > 0 ? rect.width : currentVp.width;
      const height = rect && rect.height > 0 ? rect.height : currentVp.height;
      ctx.canvasState.setViewport(toViewport(rfViewport, { width, height }));
    },
    [ctx],
  );

  useEffect(() => {
    return () => {
      if (moveTimerRef.current !== null) {
        clearTimeout(moveTimerRef.current);
        moveTimerRef.current = null;
      }
    };
  }, []);

  const handleMove = useCallback(
    (_event: MouseEvent | TouchEvent | null, rfViewport: RfViewport) => {
      const now = Date.now();
      const elapsed = now - lastMoveCommitMsRef.current;
      if (elapsed >= 120 && moveTimerRef.current === null) {
        lastMoveCommitMsRef.current = now;
        pendingMoveVpRef.current = null;
        emitViewportChanged(rfViewport);
        return;
      }
      pendingMoveVpRef.current = rfViewport;
      if (moveTimerRef.current !== null) {
        return;
      }
      moveTimerRef.current = setTimeout(() => {
        moveTimerRef.current = null;
        if (pendingMoveVpRef.current) {
          const nextVp = pendingMoveVpRef.current;
          pendingMoveVpRef.current = null;
          lastMoveCommitMsRef.current = Date.now();
          emitViewportChanged(nextVp);
        }
      }, Math.max(0, 120 - elapsed));
    },
    [emitViewportChanged],
  );

  const handleMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, rfViewport: RfViewport) => {
      if (moveTimerRef.current !== null) {
        clearTimeout(moveTimerRef.current);
        moveTimerRef.current = null;
      }
      pendingMoveVpRef.current = null;
      lastMoveCommitMsRef.current = Date.now();
      emitViewportChanged(rfViewport);
    },
    [emitViewportChanged],
  );

  const {
    actions,
    handleLoadDemo,
    handleQuickAdd,
    handleWorkspaceDragOver,
    handleWorkspaceDrop,
  } = useWorkspaceActions({
    ctx,
    containerRef,
    childDragCleanupRef,
    swimlaneFrameRef,
    lazyThumbStore,
    dropTargetFolderId,
    focusedContainerId,
    handleExpandArchive,
    fitView,
    screenToFlowPosition,
    setSelectedEdgeId,
    setQuickPeek,
    setSideExpandFolderId,
    setLightboxItem,
    setFocusedContainerId,
    setChildDragGhost,
  });

  const focusedContainerIdRef = useRef<string | null>(focusedContainerId);
  const actionsRef = useRef(actions);
  useEffect(() => {
    focusedContainerIdRef.current = focusedContainerId;
    actionsRef.current = actions;
  }, [actions, focusedContainerId]);

  // Register workspace-bound context menu actions (lightbox, focus, peek, locate, fit).
  useEffect(() => {
    const disposers: Array<() => void> = [
      ctx.ui.registerContextMenuItem({
        id: 'rf-node-lightbox',
        label: '查看大图',
        order: 2,
        group: 'inspect',
        when: ({ items }) => items.length === 1 && items[0]!.kind === 'image',
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          const item = itemId ? ctx.canvasState.getState().items.get(itemId) : undefined;
          if (item) {
            setLightboxItem(item);
          }
        },
      }),
      ctx.ui.registerContextMenuItem({
        id: 'rf-folder-focus',
        label: '聚焦此文件夹',
        order: 5,
        group: 'inspect',
        when: ({ items }) =>
          items.length === 1 && (items[0]!.kind === 'folder' || items[0]!.kind === 'group'),
        resolveLabel: ({ items }) =>
          items[0] && focusedContainerIdRef.current === items[0].id ? '退出聚焦' : '聚焦此文件夹',
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          if (!itemId) {
            return;
          }
          if (focusedContainerIdRef.current === itemId) {
            actionsRef.current.exitFocus();
          } else {
            actionsRef.current.focusContainer(itemId);
          }
        },
      }),
      ctx.ui.registerContextMenuItem({
        id: 'rf-folder-quick-peek',
        label: '悬浮速览',
        order: 6,
        group: 'inspect',
        when: ({ items }) => items.length === 1 && items[0]!.kind === 'folder',
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          if (!itemId) {
            return;
          }
          const menuState = ctx.ui.getSnapshot().contextMenu;
          actionsRef.current.openQuickPeek({
            itemId,
            mode: 'folder',
            anchorX: menuState?.x ?? 240,
            anchorY: menuState?.y ?? 160,
          });
        },
      }),
      ctx.ui.registerContextMenuItem({
        id: 'rf-folder-side-expand',
        label: '在右侧旁展',
        order: 7,
        group: 'inspect',
        when: ({ items }) => items.length === 1 && items[0]!.kind === 'folder',
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          if (itemId) {
            actionsRef.current.toggleSideExpand(itemId);
          }
        },
      }),
      ctx.ui.registerContextMenuItem({
        id: 'rf-node-locate',
        label: '定位到视图',
        order: 8,
        group: 'inspect',
        when: ({ items }) => items.length === 1,
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          if (itemId) {
            void fitView({ nodes: [{ id: itemId }], padding: 0.45, duration: 240 });
          }
        },
      }),
      ctx.ui.registerContextMenuItem({
        id: 'rf-canvas-fit-view',
        label: '适应画布视图',
        order: 8,
        group: 'inspect',
        when: ({ targetIds, allItemCount }) => targetIds.length === 0 && allItemCount > 0,
        onSelect: () => {
          void fitView({ padding: 0.2, duration: 240 });
        },
      }),
    ];
    return () => {
      for (const dispose of disposers) {
        dispose();
      }
    };
  }, [ctx, fitView]);

  const handleToggleCanvasTracks = useCallback(() => {
    if (showSwimlanes) {
      setShowSwimlanes(false);
      setFocusedSwimlaneStage(null);
      setHoveredSwimlaneStage(null);
      ctx.ui.pushToast('已隐藏画布泳道框架', 'info', 1600);
      return;
    }
    const currentItems = ctx.canvasState.getState().items;
    const frame = computeCanvasSwimlaneFrame(currentItems, swimlaneColumns);
    const patches = computeSwimlaneArrangePatches(currentItems, frame);
    if (patches.length > 0) {
      ctx.canvasState.commitGraph({ patches });
    }
    setShowSwimlanes(true);
    const rafId = window.requestAnimationFrame(() => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        return;
      }
      const latestFrame = computeCanvasSwimlaneFrame(
        ctx.canvasState.getState().items,
        swimlaneColumns,
      );
      if (latestFrame.width <= 0 || latestFrame.height <= 0) {
        return;
      }
      void fitBounds(
        {
          x: latestFrame.x,
          y: latestFrame.y,
          width: latestFrame.width,
          height: latestFrame.height,
        },
        { padding: 0.08, duration: 260 },
      );
    });
    void rafId;
    ctx.ui.pushToast('已在画布中显示 6 阶段泳道框架', 'success', 1800);
  }, [ctx, fitBounds, showSwimlanes, swimlaneColumns]);

  const handleAddToSwimlane = useCallback(
    (lane: SwimlaneColumnRect) => {
      const currentItems = ctx.canvasState.getState().items;
      const now = Date.now();
      const itemId = `lane-item-${now}-${Math.floor(Math.random() * 1000)}`;
      const pos = computeNextLaneSlot(lane, currentItems);
      const item: CanvasItem = {
        id: itemId,
        kind: 'note',
        title: `新文件_${lane.num}.md`,
        sourcePath: null,
        archiveSource: null,
        mimeType: 'text/markdown',
        position: pos,
        size: { width: 220, height: 112 },
        rotation: 0,
        zIndex: Math.max(1, currentItems.size + 1),
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { manual: true, stage: lane.stage, content: '双击编辑内容…' },
      };
      ctx.canvasState.commitGraph({ upserts: [item] });
      ctx.canvasState.setSelection([itemId], false);
      ctx.ui.pushToast(`已新建到「${lane.label}」`, 'success', 1800);
    },
    [ctx],
  );

  const handleToggleSwimlaneColumns = useCallback(
    (stage: string) => {
      setSwimlaneColumns((prev) => {
        const nextCols: Record<string, 1 | 2> = {
          ...prev,
          [stage]: prev[stage] === 2 ? 1 : 2,
        };
        const currentItems = ctx.canvasState.getState().items;
        const nextFrame = computeCanvasSwimlaneFrame(currentItems, nextCols);
        const patches = computeSwimlaneArrangePatches(currentItems, nextFrame);
        if (patches.length > 0) {
          ctx.canvasState.commitGraph({ patches });
        }
        return nextCols;
      });
    },
    [ctx],
  );

  const handleToggleFocusSwimlane = useCallback(
    (lane: SwimlaneColumnRect) => {
      if (focusedSwimlaneStage === lane.stage) {
        setFocusedSwimlaneStage(null);
        if (swimlaneFrameRef.current) {
          const f = swimlaneFrameRef.current;
          void fitBounds(
            { x: f.x, y: f.y, width: f.width, height: f.height },
            { padding: 0.08, duration: 220 },
          );
        }
        return;
      }
      setFocusedContainerId(null);
      setFocusedSwimlaneStage(lane.stage);
      void fitBounds(
        { x: lane.x, y: lane.y, width: lane.width, height: lane.height },
        { padding: 0.16, duration: 240 },
      );
    },
    [fitBounds, focusedSwimlaneStage],
  );

  return (
    <div
      className="fl-rf-workspace"
      data-testid="rf-workspace"
    >
      <div
        className="fl-rf-stage"
        ref={containerRef}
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
            onEdgeContextMenu={handleEdgeContextMenu}
            onNodeClick={handleNodeClick}
            onNodeContextMenu={handleNodeContextMenu}
            onPaneContextMenu={handlePaneContextMenu}
            onPaneClick={handlePaneClick}
            onMoveStart={handleMoveStart}
            onConnect={handleConnect}
            onConnectStart={handleConnectStart}
            onConnectEnd={handleConnectEnd}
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
          {swimlaneFrame ? (
            <CanvasSwimlaneLayer
              frame={swimlaneFrame}
              focusedStage={focusedSwimlaneStage}
              hoveredStage={hoveredSwimlaneStage}
              onAddToLane={handleAddToSwimlane}
              onToggleLaneColumns={handleToggleSwimlaneColumns}
              onToggleFocusLane={handleToggleFocusSwimlane}
            />
          ) : null}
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
              title="开启后拖拽卡片会磁吸对齐到泳道列"
              onClick={() => setTrackConstraint((v) => !v)}
            >
              轨道约束
            </button>
            <button
              type="button"
              className={showSwimlanes ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
              title={showSwimlanes ? '隐藏画布泳道框架' : '在画布中显示 6 阶段泳道框架'}
              onClick={handleToggleCanvasTracks}
            >
              6 阶段轨道
            </button>
            <button
              type="button"
              data-testid="toggle-bottom-lineage"
              className={showBottomLineage ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
              title="打开/关闭底部关联画布（关联链、目录配对与临时对照）"
              onClick={() => setShowBottomLineage((v) => !v)}
            >
              关联画布{compareIds.length > 0 ? ` · ${compareIds.length}` : ''}
            </button>
          </Panel>
          {focusedContainerId || focusedSwimlaneStage ? (
            <Panel position="top-center" className="fl-rf-focus-banner nodrag nopan">
              <span>
                正在聚焦：
                <strong>
                  {focusedSwimlaneStage ??
                    state.items.get(focusedContainerId!)?.title ??
                    focusedContainerId}
                </strong>
              </span>
              <button
                type="button"
                className="fl-rf-focus-exit"
                onClick={() => {
                  setFocusedSwimlaneStage(null);
                  actions.exitFocus();
                }}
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
            <div className="fl-rf-profile-bar" data-testid="profile-switcher">
              <div className="fl-rf-legend-title">交互预设 · {activeProfile.label}</div>
              <div className="fl-rf-profile-pills" role="group" aria-label="画布交互预设">
                {INTERACTION_PROFILES.map((profile) => (
                  <button
                    key={profile.id}
                    type="button"
                    data-profile-id={profile.id}
                    className={
                      profile.id === activeProfile.id
                        ? 'fl-rf-profile-pill is-active'
                        : 'fl-rf-profile-pill'
                    }
                    title={profile.description}
                    onClick={() => handleSelectProfile(profile.id)}
                  >
                    {profile.shortLabel}
                  </button>
                ))}
              </div>
            </div>
          </Panel>
        </ReactFlow>
      </WorkspaceActionsContext.Provider>
      {state.items.size === 0 && !showSwimlanes ? (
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
                添加文件夹与节点，拖拽圆点即可建立关系连线。{ctx.bridge.isTauri() && '拖入文件夹移动文件，按住 Ctrl 拖入可复制。'}按 <kbd className="rounded border border-border bg-popover px-1 py-0.5 font-mono text-[10px]">Ctrl+K</kbd> 搜索，按 <kbd className="rounded border border-border bg-popover px-1 py-0.5 font-mono text-[10px]">Space</kbd> 预览。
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

      {quickPeek && state.items.get(quickPeek.itemId) ? (
        <QuickPeekPopover
          item={state.items.get(quickPeek.itemId)!}
          mode={quickPeek.mode}
          anchorX={quickPeek.anchorX}
          anchorY={quickPeek.anchorY}
          childrenItems={listDirectChildItems(state.items, quickPeek.itemId)}
          listFolderChildren={actions.listFolderChildren}
          requestFolderThumbnails={actions.requestFolderThumbnails}
          getLazyThumbMap={actions.getLazyThumbMap}
          subscribeLazyThumbs={actions.subscribeLazyThumbs}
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
          childrenItems={listDirectChildItems(state.items, sideExpandFolderId)}
          listFolderChildren={actions.listFolderChildren}
          requestFolderThumbnails={actions.requestFolderThumbnails}
          getLazyThumbMap={actions.getLazyThumbMap}
          subscribeLazyThumbs={actions.subscribeLazyThumbs}
          onClose={() => setSideExpandFolderId(null)}
          onPinRef={(sourceFolderId, child) => actions.pinRefCard(sourceFolderId, child)}
          onOpenLightbox={(child) => setLightboxItem(child)}
        />
      ) : null}

      {lightboxItem ? (
        <LightboxModal item={lightboxItem} onClose={() => setLightboxItem(null)} />
      ) : null}

      {childDragGhost ? (
        <div
          className={
            childDragGhost.canDrop
              ? 'fl-rf-child-drag-ghost is-ready'
              : 'fl-rf-child-drag-ghost'
          }
          style={{
            left: `${childDragGhost.x + 12}px`,
            top: `${childDragGhost.y + 12}px`,
          }}
          aria-hidden="true"
        >
          <div className="fl-rf-child-drag-ghost-thumb">
            {childDragGhost.kind === 'image' && childDragGhost.displayUrl ? (
              <img src={childDragGhost.displayUrl} alt="" draggable={false} />
            ) : (
              <NodeKindIcon kind={childDragGhost.kind} size={16} />
            )}
          </div>
          <div className="fl-rf-child-drag-ghost-meta">
            <span className="truncate">{childDragGhost.title}</span>
            <span className="fl-rf-child-drag-ghost-hint">
              {childDragGhost.canDrop ? '松开创建独立节点' : '拖出文件夹外'}
            </span>
          </div>
        </div>
      ) : null}

      {rejection ? (
        <div className="fl-rf-rejection" role="status" data-testid="connection-rejected">
          连接被拒绝：{rejection}
        </div>
      ) : null}

      {pendingWireDrop ? (
        <WireDropPopup
          pending={pendingWireDrop}
          profile={activeProfile}
          sourceTitle={state.items.get(pendingWireDrop.sourceNodeId)?.title ?? '节点'}
          stageRect={pendingWireDrop.stageRect ?? null}
          onSelect={handleSelectWireCandidate}
          onCancel={() => setPendingWireDrop(null)}
        />
      ) : null}
      </div>

      {showBottomLineage ? (
        <BottomLineagePanel
          items={state.items}
          relations={state.relations}
          selectedIds={Array.from(state.selection)}
          pinnedCenterId={pinnedLineageCenterId}
          compareIds={compareIds}
          height={bottomLineageHeight}
          onHeightChange={setBottomLineageHeight}
          onClose={() => setShowBottomLineage(false)}
          onPinCenter={setPinnedLineageCenterId}
          onLocateItem={handleLocateItem}
          onAddCompare={handleAddCompare}
          onRemoveCompare={handleRemoveCompare}
          onUpdateRelation={handleUpdateRelationMeta}
          onRemoveRelation={(id) => actions.removeRelation(id)}
          onCreateRelation={handleCreateTypedRelation}
        />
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
