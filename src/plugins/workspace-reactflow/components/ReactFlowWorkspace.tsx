import { flushSync } from 'react-dom';
import { watchNotePaperSkin } from './notePaperSkin';
import { NoteOverviewContext, NoteOverviewStore, noteHitId } from './noteOverviewStore';
import { mapNodeClass, settleIncidentPreview, type DragPreview } from './dragPreview';
import * as prefs from '../settings';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
  useReactFlowStoreApi,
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

import type { CanvasItem, LODLevel } from '@shared/domain';
import type { WorkspaceComponentProps } from '@core/services/workspace.service';
import {
  toFlowEdges,
  toFlowNodes,
  toViewport,
  withFlowSelection,
  withPreservedMeasured,
} from '../logic/converters';
import { RELATION_KIND_COLORS } from '../logic/edgeMeta';
import { buildLineageView, type LineagePayloadLike } from '../logic/lineage';
import {
  getCanvasProfileService,
  getFileRelationCardService,
  getFolderContainerService,
  getLineagePanelService,
  getProjectIntelligenceService,
} from '../logic/services';
import {
  computeCanvasSwimlaneFrame,
  computeLaneColumnPatches,
  computeNextLaneSlot,
  computeSwimlaneArrangePatches,
  computeSwimlaneReflow,
  resolveItemStage,
  type SwimlaneColumnRect,
  type SwimlaneFrameLayout,
} from '../logic/swimlanes';
import { visibleGraphsEqual } from '../logic/visibility';
import {
  INTERACTION_PROFILES,
  getInteractionProfile,
  type InteractionProfileId,
} from '../logic/profile';
import type { CanvasFlowEdge, CanvasFlowNode } from '../types';
import {
  WorkspaceActionsContext,
  type QuickPeekMode,
  type QuickPeekRequest,
} from '../types/workspaceActions';
import { NodeKindIcon } from './CanvasNodes';
import { CanvasSwimlaneLayer } from './CanvasSwimlaneLayer';
import { QuickPeekPopover } from './QuickPeekPopover';
import './ReactFlowNodes.css';
import './ReactFlowWorkspace.css';
import './ReactFlowOverlays.css';
import './ReactFlowFeatures.css';
import { useCanvasDragSync, type DragSnapCache } from './useCanvasDragSync';
import { createInsertedNoteItem } from '../logic/edgeMeta';
import { FileTools } from '../../../core/file-tools/FileTools';
import { useWorkspaceActions } from './useWorkspaceActions';
import { GuideLayer, type GuideSetter } from './HelperLines';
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

const EMPTY_LINEAGE_PANEL_SNAP = {
  open: false,
  height: 250,
  pinnedCenterId: null as string | null,
  compareIds: [] as string[],
};

function WorkspaceCanvas({ ctx }: WorkspaceComponentProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [noteOverview] = useState(() => new NoteOverviewStore());
  const { fitView, fitBounds, screenToFlowPosition, getZoom } = useReactFlow<
    CanvasFlowNode,
    CanvasFlowEdge
  >();
  const updateNodeInternals = useUpdateNodeInternals();
  const {optionsStore} = useReactFlowStoreApi();
  useEffect(() => {
    // Same forced handle measurement as XYFlow's useUpdateNodeInternals, using
    // the already-known native elements rather than N queries over N nodes.
    noteOverview.setMeasure((updates)=>optionsStore.getState().updateNodeInternals(updates,{triggerFitView:false}));
    return ()=>noteOverview.setMeasure(null);
  },[noteOverview,optionsStore]);
  const ui = useSyncExternalStore(
    (listener) => ctx.ui.subscribe(listener),
    () => ctx.ui.getSnapshot(),
  );
  const beforeRegion = useRef<Parameters<typeof fitBounds>[0] | null>(null);
  const canvas = useMemo(
    () => ({
      bounds: () => containerRef.current?.getBoundingClientRect() ?? null,
      toWorld: screenToFlowPosition,
      fitRegion: (region: Parameters<typeof fitBounds>[0]) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect?.width || !rect.height) return;
        if (!beforeRegion.current) {
          const start = screenToFlowPosition({ x: rect.left, y: rect.top });
          const end = screenToFlowPosition({ x: rect.right, y: rect.bottom });
          beforeRegion.current = { ...start, width: end.x - start.x, height: end.y - start.y };
        }
        // Leave canvas space around the material cards for dragging out references.
        const margin = Math.max(0, (rect.width - region.width) / 2);
        void fitBounds(
          { ...region, x: region.x - margin, width: region.width + 2 * margin },
          { padding: '8%', duration: 240 },
        );
      },
    }),
    [screenToFlowPosition, fitBounds],
  );

  const subscribe = useCallback(
    (onStoreChange: () => void) => ctx.canvasState.subscribeNonViewport(onStoreChange),
    [ctx],
  );
  const getSnapshot = useCallback(() => ctx.canvasState.getNonViewportState(), [ctx]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const largeBoard = state.items.size >= 900;
  useEffect(() => {
    const root = containerRef.current;
    if (largeBoard && root) return watchNotePaperSkin(root);
  }, [largeBoard]);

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
        // Folder and panel previews must never adopt a zoomed canvas variant.
        if (ready.lodLevel !== 'lod1') continue;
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
  const dragPreviewRef = useRef<DragPreview | null>(null);

  const rebuildNodes = useCallback(
    (nextOverlays: RenderOverlays) => {
      const current = ctx.canvasState.getState();
      const settled = settleIncidentPreview(dragPreviewRef, current.relations);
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
          const position = settled?.id === node.id ? settled.position : local?.position;
          return position ? { ...node, position: { ...position }, dragging: true } : node;
        }),
      );
    },
    [commitNodes, ctx, handleExpandArchive],
  );

  const applyOverlays = useCallback(
    (updater: OverlayUpdater) => {
      const previous = overlaysRef.current;
      const next = updater(previous);
      if (next === previous) {
        return;
      }
      overlaysRef.current = next;
      setOverlays(next);
      // In a disconnected graph the stage styles isolated lineage directly.
      // Preserve card references and avoid a second full rebuild on selection.
      if (
        ctx.canvasState.getState().relations.size === 0 &&
        next.visible === previous.visible &&
        next.folderContainer === previous.folderContainer &&
        next.schemaMode === previous.schemaMode &&
        next.schemaModels === previous.schemaModels
      )
        return;
      rebuildNodes(next);
    },
    [ctx, rebuildNodes],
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

  const guideSetter = useRef<GuideSetter | null>(null);
  const setGuides = useCallback<GuideSetter>((value) => guideSetter.current?.(value), []);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [profileId] = prefs.profile.useValue();
  const activeProfile = useMemo(() => getInteractionProfile(profileId), [profileId]);
  const [smartRouting, setSmartRouting] = prefs.routing.useValue();
  const [showEdges, setShowEdges] = prefs.edges.useValue();
  const [trackConstraint, setTrackConstraint] = prefs.constraint.useValue();
  const connectingStartRef = useRef<{
    nodeId: string;
    handleId: string | null;
    handleType: 'source' | 'target';
  } | null>(null);
  const lineagePanelApi = getLineagePanelService(ctx);
  const subscribeLineagePanel = useCallback(
    (onChange: () => void) => (lineagePanelApi ? lineagePanelApi.subscribe(onChange) : () => {}),
    [lineagePanelApi],
  );
  const getLineagePanelSnap = useCallback(
    () => (lineagePanelApi ? lineagePanelApi.getState() : EMPTY_LINEAGE_PANEL_SNAP),
    [lineagePanelApi],
  );
  const lineagePanelSnap = useSyncExternalStore(
    subscribeLineagePanel,
    getLineagePanelSnap,
    getLineagePanelSnap,
  );
  const intelApi = getProjectIntelligenceService(ctx);
  const subscribeIntel = useCallback(
    (onChange: () => void) => (intelApi ? intelApi.subscribe(onChange) : () => {}),
    [intelApi],
  );
  const getIntelRevision = useCallback(() => (intelApi ? intelApi.getRevision() : 0), [intelApi]);
  useSyncExternalStore(subscribeIntel, getIntelRevision, getIntelRevision);
  const intelDisplayMode = intelApi?.getCanvasDisplayMode() ?? 'spatial';
  useEffect(() => {
    if (intelDisplayMode === 'spatial' && beforeRegion.current) {
      void fitBounds(beforeRegion.current, { padding: 0, duration: 240 });
      beforeRegion.current = null;
    }
  }, [intelDisplayMode, fitBounds]);
  const [legendOpen, setLegendOpen] = useState(false);
  const [showSwimlanes, setShowSwimlanes] = useState(false);
  const [swimlaneColumns, setSwimlaneColumns] = useState<Record<string, 1 | 2>>({});
  const [columnsByItems] = useState(
    () => new WeakMap<ReadonlyMap<string, CanvasItem>, Record<string, 1 | 2>>(),
  );
  const [focusedContainerId, setFocusedContainerId] = useState<string | null>(null);
  const [focusedSwimlaneStage, setFocusedSwimlaneStage] = useState<string | null>(null);
  useEffect(() => {
    const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)');
    const sync = () => noteOverview.configure(Boolean(fine?.matches) &&
      state.items.size >= 900 && state.relations.size === 0 &&
      !focusedContainerId && !focusedSwimlaneStage && !overlays.schemaMode,
      getZoom());
    sync();
    fine?.addEventListener?.('change', sync);
    return () => {
      fine?.removeEventListener?.('change', sync);
    };
  }, [noteOverview, state.items.size, state.relations.size, focusedContainerId, focusedSwimlaneStage, overlays.schemaMode, getZoom]);
  const [hoveredSwimlaneStage, setHoveredSwimlaneStage] = useState<string | null>(null);
  const [dropTargetFolderId, setDropTargetFolderId] = useState<string | null>(null);
  const [quickPeek, setQuickPeek] = useState<QuickPeekRequest | null>(null);
  const [sideExpandFolderId, setSideExpandFolderId] = useState<string | null>(null);
  const setLightboxItem = useCallback(
    (next: CanvasItem | null | ((prev: CanvasItem | null) => CanvasItem | null)) => {
      const resolved = typeof next === 'function' ? next(null) : next;
      if (resolved) {
        ctx.emit('ui:open-lightbox', { itemId: resolved.id });
      } else {
        ctx.emit('ui:close-lightbox');
      }
    },
    [ctx],
  );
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
  useEffect(() => {
    if (!showSwimlanes) return;
    const unregister = ctx.canvasState.registerItemLayout({
      group: resolveItemStage,
      reflow: (previous, next) => computeSwimlaneReflow(previous, next, swimlaneColumns),
    });
    // Undo/redo restores the original item map. Retain its column configuration
    // only as long as that snapshot is still reachable in history.
    const unsubscribe = ctx.canvasState.subscribeNonViewport((next, prev) => {
      if (next.items === prev.items) return;
      columnsByItems.set(prev.items, swimlaneColumns);
      const restored = columnsByItems.get(next.items);
      if (restored) setSwimlaneColumns(restored);
    });
    return () => {
      unsubscribe();
      unregister();
    };
  }, [ctx, columnsByItems, showSwimlanes, swimlaneColumns]);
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
      prefs.selectProfile(ctx, nextId);
      ctx.ui.pushToast(
        `已切换交互预设：${next.label}（默认连线 ${next.defaultRelationKind}）`,
        'info',
        1800,
      );
    },
    [ctx],
  );

  // Escape exits Focus Mode cleanly.
  useEffect(() => {
    if (quickPeek || (!focusedContainerId && !focusedSwimlaneStage)) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !intelApi?.getVersionPeekTarget?.() &&
        !intelApi?.getActiveMaterialLens?.()
      ) {
        setFocusedContainerId(null);
        setFocusedSwimlaneStage(null);
        void fitView({ padding: 0.2, duration: 220 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedContainerId, focusedSwimlaneStage, fitView, quickPeek, intelApi]);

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
        if (
          next.items === prev.items &&
          next.relations === prev.relations &&
          next.relations.size === 0 &&
          !currentOverlays.schemaMode
        ) {
          const selected = withFlowSelection(nodesRef.current, next.selection);
          if (selected !== nodesRef.current) commitNodes(selected);
          return;
        }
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
  }, [ctx, commitNodes, rebuildNodes]);

  // Lineage highlight (feature-lineage-tracker): dim unrelated nodes/edges.
  useEffect(() => {
    const dispose = ctx.on('lineage:changed', (payload) => {
      const view = buildLineageView(payload as unknown as LineagePayloadLike);
      applyOverlays((prev) => {
        if (
          prev.lineage.active === view.active &&
          (!view.active || ctx.canvasState.getState().relations.size === 0)
        ) {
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
    const capsules = Array.from(state.items.values())
      .filter((item) => item.metadata.folderCapsule === true)
      .map((item) => item.id)
      .sort()
      .join(',');
    return `${overlays.schemaMode ? 'schema' : 'plain'}|${hidden}|${collapsed}|${capsules}`;
  }, [overlays.schemaMode, overlays.visible, state.items]);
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
    const disposeFitView = ctx.on('intent:fit-view', ({ padding, nodeIds }) => {
      void fitView({
        ...(nodeIds && nodeIds.length > 0 ? { nodes: nodeIds.map((id) => ({ id })) } : {}),
        padding: padding ?? 0.2,
        duration: 250,
      });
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
    const base = toFlowEdges(relations, forceEdgeType, buildEdgeOverlays(overlays));
    if (!selectedEdgeId) {
      return base;
    }
    return base.map((edge) => (edge.id === selectedEdgeId ? { ...edge, selected: true } : edge));
  }, [
    activeProfile.edgeRoutingOverride,
    state.relations,
    smartRouting,
    showEdges,
    selectedEdgeId,
    overlays,
  ]);

  const { handleNodesChange, handleNodeDragStart, handleNodeDragStop, handleConnect } =
    useCanvasDragSync({
      ctx,
      containerRef,
      getZoom,
      nodesRef,
      activeDragIdsRef,
      dragSnapCacheRef,
      dragPreviewRef,
      swimlaneFrameRef,
      trackConstraint,
      commitNodes,
      setGuides,
      setSelectedEdgeId,
      setDropTargetFolderId,
      setHoveredSwimlaneStage,
    });

  const handleConnectStart: OnConnectStart = useCallback((_event, params) => {
    noteOverview.setWiring(Boolean(params.nodeId));
    if (!params.nodeId) {
      connectingStartRef.current = null;
      return;
    }
    connectingStartRef.current = {
      nodeId: params.nodeId,
      handleId: params.handleId ?? null,
      handleType: params.handleType === 'target' ? 'target' : 'source',
    };
  }, [noteOverview]);

  const handleConnectEnd: OnConnectEnd = useCallback(
    (event, connectionState) => {
      noteOverview.setWiring(false);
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
      getCanvasProfileService(ctx)?.openWireDrop({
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
    [activeProfile.wireDropMenuEnabled, ctx, noteOverview, screenToFlowPosition],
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
      noteOverview.camera(rfViewport.zoom);
      containerRef.current?.toggleAttribute('data-overview', rfViewport.zoom < 0.2);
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
      moveTimerRef.current = setTimeout(
        () => {
          moveTimerRef.current = null;
          if (pendingMoveVpRef.current) {
            const nextVp = pendingMoveVpRef.current;
            pendingMoveVpRef.current = null;
            lastMoveCommitMsRef.current = Date.now();
            emitViewportChanged(nextVp);
          }
        },
        Math.max(0, 120 - elapsed),
      );
    },
    [emitViewportChanged, noteOverview],
  );

  const handleMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, rfViewport: RfViewport) => {
      noteOverview.camera(rfViewport.zoom);
      containerRef.current?.toggleAttribute('data-overview', rfViewport.zoom < 0.2);
      if (moveTimerRef.current !== null) {
        clearTimeout(moveTimerRef.current);
        moveTimerRef.current = null;
      }
      pendingMoveVpRef.current = null;
      lastMoveCommitMsRef.current = Date.now();
      emitViewportChanged(rfViewport);
    },
    [emitViewportChanged, noteOverview],
  );

  const { actions, handleLoadDemo, handleQuickAdd, handleWorkspaceDragOver, handleWorkspaceDrop } =
    useWorkspaceActions({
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
  useEffect(
    () =>
      ctx.ui.registerCanvasFileDrag((event, { item, sourceId, onPlaced }) => {
        actionsRef.current.startChildDrag(sourceId ?? '', item, event, onPlaced);
      }),
    [ctx],
  );
  useEffect(() => {
    focusedContainerIdRef.current = focusedContainerId;
    actionsRef.current = actions;
  }, [actions, focusedContainerId]);

  // Subfolder expand/collapse intents emitted by the left canvas directory tree.
  useEffect(() => {
    const disposeOpen = ctx.on('intent:open-subfolder', ({ parentFolderId, subFolder, path }) => {
      if (path) actionsRef.current.openSubFolderPath(path);
      else actionsRef.current.openSubFolderNode(parentFolderId, subFolder);
    });
    const disposeCollapse = ctx.on('intent:collapse-subfolder', ({ subFolderId }) => {
      actionsRef.current.collapseSubFolderNode(subFolderId);
    });
    return () => {
      disposeOpen();
      disposeCollapse();
    };
  }, [ctx]);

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
        label: '浏览文件夹',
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
  }, [ctx, fitView, setLightboxItem]);

  const arrangeTracks = useCallback((columns: Record<string, 1 | 2>) => {
    const { items, relations } = ctx.canvasState.getState();
    const plan = computeCanvasSwimlaneFrame(items, columns, 'arrange');
    const patches = computeSwimlaneArrangePatches(items, plan);
    // Retire generated groups in the same undo step. Preserve any group
    // that has become an endpoint of a user-created connection.
    const legacy = new Set<string>();
    for (const item of items.values()) {
      if (item.kind === 'group' && item.metadata.swimlane === true && item.id.startsWith('swimlane:')) {
        legacy.add(item.id);
      }
    }
    if (legacy.size) {
      for (const relation of relations.values()) {
        legacy.delete(relation.sourceId);
        legacy.delete(relation.targetId);
      }
    }
    if (patches.length || legacy.size) {
      ctx.canvasState.commitGraph({
        layoutApplied: true,
        deletes: [...legacy],
        patches: legacy.size
          ? patches.map((patch) =>
              legacy.has(items.get(patch.id)?.parentGroupId ?? '')
                ? { ...patch, parentGroupId: null }
                : patch,
            )
          : patches,
      });
    }
    setShowSwimlanes(true);
  }, [ctx]);

  const showTracks = useCallback(() => {
    arrangeTracks(swimlaneColumns);
    setFocusedSwimlaneStage(null);
    setHoveredSwimlaneStage(null);
    window.requestAnimationFrame(() => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect?.width || !rect.height) return;
      const frame = computeCanvasSwimlaneFrame(ctx.canvasState.getState().items, swimlaneColumns);
      void fitBounds(frame, { padding: '5%', duration: 260 });
    });
  }, [arrangeTracks, ctx, fitBounds, swimlaneColumns]);

  const hideTracks = useCallback(() => {
    setShowSwimlanes(false);
    setFocusedSwimlaneStage(null);
    setHoveredSwimlaneStage(null);
  }, []);

  useEffect(() => {
    const dispose = ctx.on('intent:apply-swimlanes', ({ canvasLayer, clear }) => {
      if (clear) hideTracks();
      else if (canvasLayer) showTracks();
    });
    return () => { dispose(); };
  }, [ctx, hideTracks, showTracks]);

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
      if (!swimlaneFrame) return;
      const count = swimlaneColumns[stage] === 2 ? 1 : 2;
      const patches = computeLaneColumnPatches(
        ctx.canvasState.getState().items, swimlaneFrame, stage, count,
      );
      setSwimlaneColumns({ ...swimlaneColumns, [stage]: count });
      if (patches.length) ctx.canvasState.commitGraph({ patches, layoutApplied: true });
    },
    [ctx, swimlaneColumns, swimlaneFrame],
  );

  const handleToggleFocusSwimlane = useCallback(
    (lane: SwimlaneColumnRect) => {
      if (focusedSwimlaneStage === lane.stage) {
        setFocusedSwimlaneStage(null);
        if (swimlaneFrameRef.current) {
          const f = swimlaneFrameRef.current;
          void fitBounds(
            { x: f.x, y: f.y, width: f.width, height: f.height },
            { padding: '5%', duration: 220 },
          );
        }
        return;
      }
      setFocusedContainerId(null);
      setFocusedSwimlaneStage(lane.stage);
      void fitBounds(
        { x: lane.x, y: lane.y, width: lane.width, height: lane.height },
        { padding: '12%', duration: 240 },
      );
    },
    [fitBounds, focusedSwimlaneStage],
  );

  return (
    <div className="fl-rf-workspace" data-testid="rf-workspace">
      <div
        className="fl-rf-stage"
        ref={containerRef}
        onPointerOverCapture={(e) => {
          // A touch/pen synthesizes pointerover immediately before the first
          // contact, even on a hover-less device. Restore real controls before
          // pointerdown, not after a click or a second gesture.
          if (e.pointerType === 'touch' || e.pointerType === 'pen') {
            flushSync(() => noteOverview.inputMode(e.pointerType));
          } else if (!e.buttons) {
            noteOverview.inputMode(e.pointerType);
            noteOverview.setHot('hover', noteHitId(e.target));
          }
        }}
        onPointerDownCapture={(e) => {
          if (e.pointerType === 'touch' || e.pointerType === 'pen') {
            flushSync(() => noteOverview.inputMode(e.pointerType));
          }
          noteOverview.flushMeasurements();
        }}
        onPointerLeave={() => noteOverview.setHot('hover', null)}
        onFocusCapture={(e) => noteOverview.setHot('focus', noteHitId(e.target))}
        onBlurCapture={(e) => noteOverview.setHot('focus', noteHitId(e.relatedTarget))}
        data-isolated-lineage={(state.relations.size === 0 && overlays.lineage.active) || undefined}
        onDragOver={handleWorkspaceDragOver}
        onDrop={handleWorkspaceDrop}
      >
        <NoteOverviewContext.Provider value={noteOverview}>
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
              nodeClassName={mapNodeClass}
              pannable
              zoomable
              nodeColor="var(--muted-foreground, #3b4254)"
              maskColor="color-mix(in srgb, var(--background, #0c0d10) 72%, transparent)"
            />
            <GuideLayer ref={guideSetter} />
            <ViewportPortal>
              {ui.canvasOverlays.map(({ id, space, component: Layer }) =>
                space === 'world' ? <Layer key={id} ctx={ctx} canvas={canvas} /> : null,
              )}
            </ViewportPortal>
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
              <FileTools
                addNote={(text) => {
                  const source = state.items.get(Array.from(state.selection)[0]!);
                  if (!source) return;
                  const note = createInsertedNoteItem({
                    x: source.position.x + source.size.width + 160,
                    y: source.position.y + 100,
                  });
                  note.metadata.content = text;
                  note.title = '图片识字';
                  ctx.canvasState.commitGraph({ upserts: [note] });
                  ctx.canvasState.setSelection([note.id], false);
                }}
                className="fl-rf-quick-pill"
                bridge={ctx.bridge}
                state={ctx.canvasState}
                paths={Array.from(state.selection).flatMap((id) => {
                  const path = state.items.get(id)?.sourcePath;
                  return path ? [path] : [];
                })}
              />
              <button
                type="button"
                className={showEdges ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
                title="切换关联线显隐"
                onClick={() => setShowEdges((v) => !v)}
              >
                关联线
              </button>
              {intelDisplayMode !== 'tracks' && (
                <>
                  <button
                    type="button"
                    className={trackConstraint ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
                    title="开启后拖拽卡片会磁吸对齐到泳道列"
                    onClick={() => setTrackConstraint((v) => !v)}
                  >
                    拖动吸附
                  </button>
                  <button
                    type="button"
                    className={showSwimlanes ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'}
                    title={showSwimlanes ? '隐藏画布泳道框架' : '在画布中显示 6 阶段泳道框架'}
                    aria-pressed={showSwimlanes}
                    onClick={showSwimlanes ? hideTracks : showTracks}
                  >
                    阶段泳道
                  </button>
                </>
              )}
              {lineagePanelApi && (
                <button
                  type="button"
                  data-testid="toggle-bottom-lineage"
                  className={
                    lineagePanelSnap.open ? 'fl-rf-quick-pill is-active' : 'fl-rf-quick-pill'
                  }
                  title="打开/关闭底部关联面板（上下游、目录配对与临时对照）"
                  onClick={() => lineagePanelApi?.toggle()}
                >
                  关联
                  {lineagePanelSnap.compareIds.length > 0
                    ? ` · ${lineagePanelSnap.compareIds.length}`
                    : ''}
                </button>
              )}
              {(focusedContainerId ||
                focusedSwimlaneStage ||
                intelApi?.getActiveMaterialLens?.() ||
                overlays.lineage.active) && (
                <button
                  type="button"
                  className="fl-rf-quick-pill"
                  onClick={() => {
                    if (focusedContainerId || focusedSwimlaneStage) {
                      setFocusedSwimlaneStage(null);
                      actions.exitFocus();
                    }
                    intelApi?.setActiveMaterialLens?.(null);
                    if (overlays.lineage.active) ctx.canvasState.setSelection([]);
                  }}
                >
                  清除全部高亮与聚焦
                </button>
              )}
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
              {intelDisplayMode === 'tracks' ? (
                <button
                  type="button"
                  aria-expanded={legendOpen}
                  onClick={() => setLegendOpen((v) => !v)}
                >
                  连线与交互预设 {legendOpen ? '▴' : '▾'}
                </button>
              ) : (
                <div className="fl-rf-legend-title">连线</div>
              )}
              {intelDisplayMode !== 'tracks' || legendOpen ? (
                <>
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
                </>
              ) : null}
            </Panel>
          </ReactFlow>
        </WorkspaceActionsContext.Provider>
        </NoteOverviewContext.Provider>
        {state.items.size === 0 && !showSwimlanes && intelDisplayMode !== 'tracks' ? (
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
                <h2 className="m-0 text-base font-semibold text-foreground">
                  开始搭建你的空间画布
                </h2>
                <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                  添加文件夹与节点，拖拽圆点即可建立关系连线。
                  {ctx.bridge.isTauri() && '拖入文件夹移动文件，按住 Ctrl 拖入可复制。'}按{' '}
                  <kbd className="rounded border border-border bg-popover px-1 py-0.5 font-mono text-[10px]">
                    Ctrl+K
                  </kbd>{' '}
                  搜索，按{' '}
                  <kbd className="rounded border border-border bg-popover px-1 py-0.5 font-mono text-[10px]">
                    Space
                  </kbd>{' '}
                  预览。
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
            key={quickPeek.itemId}
            docked={sideExpandFolderId === quickPeek.itemId}
            onDockChange={(docked) => setSideExpandFolderId(docked ? quickPeek.itemId : null)}
            item={state.items.get(quickPeek.itemId)!}
            mode={quickPeek.mode}
            anchorX={quickPeek.anchorX}
            anchorY={quickPeek.anchorY}
            childrenItems={listDirectChildItems(state.items, quickPeek.itemId)}
            listFolderChildren={actions.listFolderChildren}
            requestFolderThumbnails={actions.requestFolderThumbnails}
            getLazyThumbMap={actions.getLazyThumbMap}
            subscribeLazyThumbs={actions.subscribeLazyThumbs}
            onClose={() => {
              setQuickPeek(null);
              setSideExpandFolderId(null);
            }}
            onModeChange={(nextMode: QuickPeekMode) =>
              setQuickPeek((prev) => (prev ? { ...prev, mode: nextMode } : null))
            }
            onSelectVersion={(itemId, versionId) => {
              actions.updateItemMetadata(itemId, { activeVersionId: versionId });
              ctx.ui.pushToast(`已切换封面版本：${versionId}`, 'success', 1600);
            }}
            onDragFile={actions.startChildDrag}
            onPinRef={(sourceFolderId, child) => actions.pinRefCard(sourceFolderId, child)}
            onOpenLightbox={(child) => setLightboxItem(child)}
          />
        ) : null}

        {childDragGhost ? (
          <div
            className={
              childDragGhost.canDrop ? 'fl-rf-child-drag-ghost is-ready' : 'fl-rf-child-drag-ghost'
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
                {childDragGhost.materialTarget
                  ? '追加所属物料 · ' + childDragGhost.materialTarget
                  : childDragGhost.workingTarget
                    ? childDragGhost.canDrop
                      ? '松开加入修改中'
                      : '仅限本文件夹的文件'
                    : childDragGhost.canDrop
                      ? '松开创建引用卡'
                      : '拖到画布空白处'}
              </span>
            </div>
          </div>
        ) : null}

        {rejection ? (
          <div className="fl-rf-rejection" role="status" data-testid="connection-rejected">
            连接被拒绝：{rejection}
          </div>
        ) : null}
      </div>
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
