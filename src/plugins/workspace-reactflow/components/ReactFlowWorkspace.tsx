import { useActiveWorkspaceId } from '@core/shell/WorkspaceScope';
import { ProjectCanvasCommands } from '@core/shell/ProjectCanvasCommands';
import { CanvasControls } from './CanvasControls';
import { FolderPlusIcon, PlusIcon, SearchIcon, SparklesIcon, StarIcon, SaveIcon, CornerDownRightIcon, LinkIcon, ExternalLinkIcon, EyeIcon, NetworkIcon, XIcon, InfoIcon, SettingsIcon, CheckIcon, ImageIcon, FolderOpenIcon, MinimizeIcon } from '@shared/icons';
import { CommandMenu } from '@core/shell/WorkspaceControls';
import { flushSync } from 'react-dom';
import { invalidateFolderPreviewForChanges } from '@core/file-browser';
import { watchNotePaperSkin } from './notePaperSkin';
import { NoteOverviewContext, NoteOverviewStore, noteHitId } from './noteOverviewStore';
import { canDragToWindows, dragCanvasFiles } from '@core/file-tools/nativeDrag';
import { useExternalFileDrop } from '@core/file-tools/externalDrop';
import { createFolderReferenceItem } from '@core/shell/folderReference';
import { isDiskEntry } from '@shared/diskEntry';
import { mapNodeClass, settleIncidentPreview, type DragPreview } from './dragPreview';
import * as prefs from '../settings';
import { shortcuts } from '@core/services/filePreferences';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  useReactFlow,
  useReactFlowStoreApi,
  useViewportStore,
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
import type { Context } from 'cordis';

import type { CanvasItem, LODLevel } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { CANVAS_EDGE_DASH_PATTERN, edgeRouteLabel, readCanvasEdgeAppearance } from '@shared/edgeAppearance';
import { previewConnectionLineType, routeCanvasEdge } from '../logic/edgeAppearanceGeometry';
import type { WorkspaceComponentProps } from '@core/services/workspace.service';
import {
  toFlowEdges,
  toFlowNodes,
  toViewport,
  isFiniteFlowViewport,
  safeFlowViewport,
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
import { QuickPeekPopover } from './QuickPeekPopover';
import './ReactFlowNodes.css';
import './ReactFlowWorkspace.css';
import './ReactFlowOverlays.css';
import './ReactFlowFeatures.css';
import { useFolderWorkbench } from './useFolderWorkbench';
import { useCanvasFolderWatches } from './useCanvasFolderWatches';
import { useCanvasDragSync, type DragSnapCache } from './useCanvasDragSync';
import { createInsertedNoteItem } from '../logic/edgeMeta';
import { FileTools } from '../../../core/file-tools/FileTools';
import { canvasFileSelection } from '@core/shell/canvasFileRequest';
import { FolderGridTransfer } from './FolderGridTransfer';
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
import { folderFitTarget } from './folderBlankDrag';
import { FolderPlacementLayer } from './FolderPlacementLayer';
import { useOpenFolderInBrowser } from '@core/browser-workspace';
import { FolderBrowserOverlay } from './FolderBrowserOverlay';
import { isFocusedFolderCurrent, type FocusedFolderRequest } from '../logic/folderBrowserFocus';
import { relinkPathPrefix } from '../logic/brokenLinkRelink';

const DASHED_CONNECTION_STYLE = { strokeDasharray: CANVAS_EDGE_DASH_PATTERN };

const EMPTY_LINEAGE_PANEL_SNAP = {
  open: false,
  height: 250,
  pinnedCenterId: null as string | null,
  compareIds: [] as string[],
};

function CameraDecorations() {
  // Invalid transforms must not reach XYFlow's MiniMap: its rectangle selector
  // compares NaN with ===, causing React to see a fresh snapshot on every read.
  const valid = useViewportStore(s => Number.isFinite(s.width) && s.width > 0 && Number.isFinite(s.height) && s.height > 0 &&
    isFiniteFlowViewport({x:s.transform[0],y:s.transform[1],zoom:s.transform[2]}));
  if (!valid) return null;
  return <>
    <Background
      variant={BackgroundVariant.Dots}
      gap={24}
      size={1}
      color="var(--fl-canvas-dot, #262a34)"
    />
    <MiniMap
      nodeClassName={mapNodeClass}
      pannable
      zoomable
      nodeColor="var(--muted-foreground, #3b4254)"
      maskColor="color-mix(in srgb, var(--background, #0c0d10) 72%, transparent)"
    />
  </>;
}

function WorkspaceCanvas({ ctx }: WorkspaceComponentProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  useEffect(()=>{
    const stage=containerRef.current;if(!stage)return;
    let previous='';
    let previousTier='';
    const update=()=>{
      const z=ctx.canvasState.getState().viewport.zoom;
      const next=Number.isFinite(z)&&z>0?Math.max(1,Math.min(2.6,1/z)).toFixed(2):'1';
      if(previous!==next){previous=next;stage.style.setProperty('--fl-reference-ui',next);}
      const tier=!Number.isFinite(z)?'balanced':z<0.65?'overview':z>=1.25?'detail':'balanced';
      if(previousTier!==tier){previousTier=tier;stage.dataset.zoomTier=tier;}
    };
    update();const off=ctx.canvasState.subscribeViewport(update);
    return()=>{off();stage.style.removeProperty('--fl-reference-ui');delete stage.dataset.zoomTier;};
  },[ctx]);
  const [noteOverview] = useState(() => new NoteOverviewStore());
  const { fitView: fitViewRaw, fitBounds: fitBoundsRaw, screenToFlowPosition, getZoom, getViewport, setViewport: setViewportRaw } = useReactFlow<
    CanvasFlowNode,
    CanvasFlowEdge
  >();
  const updateNodeInternals = useUpdateNodeInternals();
  const {optionsStore, viewportStore} = useReactFlowStoreApi();
  const workspace = useActiveWorkspaceId();
  const moveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingMoveVpRef = useRef<RfViewport | null>(null);
  const lastMoveCommitMsRef = useRef<number>(0);
  const lastFiniteCamera = useRef<RfViewport>(safeFlowViewport(ctx.canvasState.getState().viewport));
  const canMoveCamera = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    return Boolean(rect && Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0);
  }, []);
  const fitView = useCallback((...args: Parameters<typeof fitViewRaw>) =>
    canMoveCamera() ? fitViewRaw(...args) : Promise.resolve(false), [canMoveCamera, fitViewRaw]);
  const fitBounds = useCallback((...args: Parameters<typeof fitBoundsRaw>) =>
    canMoveCamera() && Number.isFinite(args[0].x) && Number.isFinite(args[0].y) && Number.isFinite(args[0].width) && Number.isFinite(args[0].height)
      && args[0].width > 0 && args[0].height > 0 ? fitBoundsRaw(...args) : Promise.resolve(false), [canMoveCamera, fitBoundsRaw]);
  const setViewport = useCallback((...args: Parameters<typeof setViewportRaw>) =>
    canMoveCamera() && isFiniteFlowViewport(args[0]) ? setViewportRaw(...args) : Promise.resolve(false), [canMoveCamera, setViewportRaw]);
  const suspendCamera = useCallback(() => {
    if (moveTimerRef.current !== null) clearTimeout(moveTimerRef.current);
    moveTimerRef.current = null;
    pendingMoveVpRef.current = null;
    const current = optionsStore.getState();
    // fitView queues its actual fit until the node store updates. Clear that
    // queue and interrupt a D3 transition before a hidden pane's extent is 0.
    if (current.fitViewQueued || current.fitViewResolver) {
      current.fitViewResolver?.resolve(false);
      optionsStore.setState({fitViewQueued:false, fitViewResolver:null});
    }
    const safe = lastFiniteCamera.current;
    const [x,y,zoom] = viewportStore.getState().transform;
    // Immediate setter interrupts animation; even linear D3 interpolation
    // divides by its zero extent when a retained workspace is hidden.
    if (current.panZoom) void current.panZoom.setViewport(safe, {duration:0});
    if (!isFiniteFlowViewport({x,y,zoom})) viewportStore.setState({transform:[safe.x,safe.y,safe.zoom]});
  }, [optionsStore, viewportStore]);
  useLayoutEffect(() => {
    // The active scope becomes undefined when App keeps this workspace
    // mounted but hides it. Layout effects run before the next animation tick.
    if (!canMoveCamera()) suspendCamera();
  }, [workspace, canMoveCamera, suspendCamera]);
  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    let visible = canMoveCamera();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      const next = canMoveCamera();
      if (visible && !next) suspendCamera();
      visible = next;
    });
    observer?.observe(node);
    const stop = viewportStore.subscribe(({transform:[x,y,zoom]}) => {
      const camera = {x,y,zoom};
      if (!isFiniteFlowViewport(camera)) {
        suspendCamera();
      } else if (canMoveCamera()) {
        lastFiniteCamera.current = camera;
      }
    });
    return () => { observer?.disconnect(); stop(); };
  }, [canMoveCamera, suspendCamera, viewportStore]);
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
  const canvas = useMemo(
    () => ({
      bounds: () => containerRef.current?.getBoundingClientRect() ?? null,
      toWorld: screenToFlowPosition,
      routeEdge: routeCanvasEdge,
      fitRegion: (region: Parameters<typeof fitBounds>[0]) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect?.width || !rect.height) return;
        const start = screenToFlowPosition({ x: rect.left, y: rect.top });
        const end = screenToFlowPosition({ x: rect.right, y: rect.bottom });
        const margin = Math.max(0, (rect.width - region.width) / 2);
        void fitBounds(
          { ...region, x: region.x - margin, width: region.width + 2 * margin },
          { padding: '8%', duration: 240 },
        );
        return () => {
          void fitBounds(
            { ...start, width: end.x - start.x, height: end.y - start.y },
            { padding: 0, duration: 240 },
          );
        };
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
  const edgeAppearance = readCanvasEdgeAppearance(state.extensions);
  const hasExplicitEdgeAppearance = edgeAppearance.route !== 'default';
  const workbench = useFolderWorkbench(ctx);
  const largeBoard = state.items.size >= 900;
  useEffect(() => {
    const root = containerRef.current;
    if (largeBoard && root) return watchNotePaperSkin(root);
  }, [largeBoard]);

  // Per-workspace lazy thumbnail store for indexed folder entries that are NOT
  // materialized as CanvasItems. Updating this store never mutates CanvasState.items.
  const [lazyThumbStore] = useState<LazyThumbStore>(() => createLazyThumbStore());

  useEffect(() => {
    const disposeThumbs = ctx.on('thumb:batch-ready', ({ items }) => {
      if (items.length === 0) {
        return;
      }
      const currentItems = ctx.canvasState.getState().items;
      const batch: Array<{
        id: string;
        url: string;
        lodLevel: LODLevel;
        sourcePath?: string | null;
        mtimeMs?: number;
      }> = [];
      for (const ready of items) {
        // Folder and panel previews must never adopt a zoomed canvas variant.
        if (ready.lodLevel !== 'lod1') continue;
        const url = ready.cachePath
          ? ctx.bridge.toAssetUrl(ready.cachePath, ready.cacheVersion ?? ready.mtimeMs)
          : (ready.assetUrl ?? '');
        if (url) {
          batch.push({
            id: ready.id,
            url,
            lodLevel: ready.lodLevel,
            sourcePath: currentItems.get(ready.id)?.sourcePath ?? null,
            mtimeMs: ready.mtimeMs,
          });
        }
      }
      if (batch.length > 0) {
        lazyThumbStore.ingest(batch);
      }
    });
    const disposeFsChanges = ctx.on('fs:items-changed', ({ changes, rescanRequired, rootPath }) => {
      if (changes.length > 0 || rescanRequired) {
        invalidateFolderPreviewForChanges(changes, rescanRequired, rootPath);
      }
      if (changes.length === 0) {
        return;
      }
      const staleKnown = lazyThumbStore.invalidateChanges(changes);
      if (staleKnown.length === 0) {
        return;
      }
      const tasks = lazyThumbStore.filterUnrequested(staleKnown);
      if (tasks.length === 0) {
        return;
      }
      void ctx.bridge
        .invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, {
          items: tasks,
        })
        .catch(() => {
          lazyThumbStore.releaseRequested(tasks.map((t) => t.id));
        });
    });
    return () => {
      disposeThumbs();
      disposeFsChanges();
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
  useCanvasFolderWatches(ctx, state.items, overlays.visible.hiddenIds, workbench, state.extensions);
  const [nodes, setNodes] = useState<CanvasFlowNode[]>(() =>
    toFlowNodes(
      state.items,
      state.selection,
      handleExpandArchive,
      {...buildNodeOverlays(overlays, state.relations), workbenchIds:workbench?.managedIds(), workbenchHiddenIds:workbench?.hiddenIds()},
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
          {...buildNodeOverlays(nextOverlays, current.relations), workbenchIds:workbench?.managedIds(), workbenchHiddenIds:workbench?.hiddenIds()},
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
    [commitNodes, ctx, handleExpandArchive, workbench],
  );

  useEffect(()=>{rebuildNodes(overlaysRef.current);},[rebuildNodes]);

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
  const [previewKey] = shortcuts.preview.useValue();
  const activeProfile = useMemo(() => getInteractionProfile(profileId), [profileId]);
  const [smartRouting, setSmartRouting] = prefs.routing.useValue();
  const [showEdges, setShowEdges] = prefs.edges.useValue();
  const [selectionHighlight, setSelectionHighlight] = prefs.selectionHighlight.useValue();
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
  const [focusedContainerId, setFocusedContainerId] = useState<string | null>(null);
  const [focusedFolderBrowser,setFocusedFolderBrowser]=useState<FocusedFolderRequest|null>(null);
  const openBrowsePath=useOpenFolderInBrowser();
  const currentEpoch=ctx.canvasState.getDocumentEpoch();
  const activeFocusedFolder=focusedFolderBrowser&&isFocusedFolderCurrent(focusedFolderBrowser,state.items.get(focusedFolderBrowser.itemId),currentEpoch)
    ?focusedFolderBrowser:null;
  useEffect(()=>{
    if(focusedFolderBrowser&&!activeFocusedFolder)setFocusedFolderBrowser(null);
  },[focusedFolderBrowser,activeFocusedFolder]);
  useEffect(() => {
    const fine = window.matchMedia?.('(hover: hover) and (pointer: fine)');
    const sync = () => noteOverview.configure(Boolean(fine?.matches) &&
      state.items.size >= 900 && state.relations.size === 0 &&
      !focusedContainerId && !overlays.schemaMode,
      getZoom());
    sync();
    fine?.addEventListener?.('change', sync);
    return () => {
      fine?.removeEventListener?.('change', sync);
    };
  }, [noteOverview, state.items.size, state.relations.size, focusedContainerId, overlays.schemaMode, getZoom]);
  const [dropTargetFolderId, setDropTargetFolderId] = useState<string | null>(null);
  const [quickPeek, setQuickPeek] = useState<QuickPeekRequest | null>(null);
  const [sideExpandFolderId, setSideExpandFolderId] = useState<string | null>(null);
  const setLightboxItem = useCallback(
    (next: CanvasItem | null | ((prev: CanvasItem | null) => CanvasItem | null)) => {
      const resolved = typeof next === 'function' ? next(null) : next;
      if (resolved) {
        ctx.emit('ui:open-lightbox', { itemId: resolved.id, item: resolved });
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
  const [canvasSearchOpen, setCanvasSearchOpen] = useState(false);
  const [canvasSearchQuery, setCanvasSearchQuery] = useState('');
  const [canvasSearchIdx, setCanvasSearchIdx] = useState(0);
  const [relinkOpen, setRelinkOpen] = useState(false);
  const [relinkOld, setRelinkOld] = useState('');
  const [relinkNew, setRelinkNew] = useState('');
  const relinkPreview = useMemo(
    () => (relinkOpen ? relinkPathPrefix(state.items, relinkOld, relinkNew) : []),
    [relinkOpen, state.items, relinkOld, relinkNew],
  );
  const canvasSearchMatches = useMemo(() => {
    if (!canvasSearchOpen) return [];
    const q = canvasSearchQuery.trim().toLowerCase();
    const all = Array.from(state.items.values());
    if (!q) return all.slice(0, 20);
    return all
      .filter(
        (it) =>
          it.title.toLowerCase().includes(q) ||
          (it.sourcePath ?? '').toLowerCase().includes(q) ||
          String(it.metadata.content ?? '').toLowerCase().includes(q),
      )
      .slice(0, 30);
  }, [canvasSearchOpen, canvasSearchQuery, state.items]);

  const handleCanvasKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isEditable || activeFocusedFolder) return;
      const bookmarkKey = `filelane.cameraBookmarks.${state.rootPath ?? 'default'}`;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setCanvasSearchOpen(true);
        setCanvasSearchIdx(0);
        return;
      }
      if (/^[1-9]$/.test(e.key) && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
        e.preventDefault();
        try {
          const map = JSON.parse(localStorage.getItem(bookmarkKey) ?? '{}') as Record<
            string,
            { x: number; y: number; zoom: number }
          >;
          map[e.key] = getViewport();
          localStorage.setItem(bookmarkKey, JSON.stringify(map));
          ctx.ui.pushToast(`已保存镜头书签 ${e.key}`, 'info', 1200);
        } catch {
          // ignore storage errors
        }
        return;
      }
      if (
        !canvasSearchOpen &&
        !relinkOpen &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        state.selection.size > 0
      ) {
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        const moves: Array<{ id: string; position: { x: number; y: number } }> = [];
        for (const id of state.selection) {
          const item = state.items.get(id);
          if (!item || item.metadata.locked === true) continue;
          moves.push({ id, position: { x: item.position.x + dx, y: item.position.y + dy } });
        }
        if (moves.length > 0) {
          e.preventDefault();
          ctx.emit('intent:move-items', { moves });
        }
        return;
      }
      if (/^[1-9]$/.test(e.key) && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        try {
          const map = JSON.parse(localStorage.getItem(bookmarkKey) ?? '{}') as Record<
            string,
            { x: number; y: number; zoom: number }
          >;
          const vp = map[e.key];
          if (vp) {
            e.preventDefault();
            void setViewport(vp, { duration: 220 });
            ctx.ui.pushToast(`已跳转至镜头书签 ${e.key}`, 'info', 1200);
          }
        } catch {
          // ignore storage errors
        }
      }
    },
    [activeFocusedFolder, canvasSearchOpen, relinkOpen, ctx, getViewport, setViewport, state.rootPath, state.selection, state.items],
  );

  useEffect(() => {
    return () => {
      childDragCleanupRef.current?.();
      childDragCleanupRef.current = null;
    };
  }, []);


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
    if (activeFocusedFolder || quickPeek || !focusedContainerId) {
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
        void fitView({ padding: 0.2, duration: 220 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedContainerId, fitView, quickPeek, intelApi, activeFocusedFolder]);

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
        // This scheduled intent may coincide with switching workspaces.
        // Auto-fit is immediate; interactive fit controls keep animation.
        duration: 0,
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
    const uiService = ctx.ui;
    return () => {
      uiService.closeContextMenu();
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
    const base = toFlowEdges(relations, forceEdgeType, { ...buildEdgeOverlays(overlays), appearance: edgeAppearance });
    if (!selectedEdgeId) {
      return base;
    }
    return base.map((edge) => (edge.id === selectedEdgeId ? { ...edge, selected: true } : edge));
  }, [
    activeProfile.edgeRoutingOverride,
    state.relations,
    edgeAppearance,
    smartRouting,
    showEdges,
    selectedEdgeId,
    overlays,
  ]);

  const [pendingNodeTransfer, setPendingNodeTransfer] = useState<{
    paths: string[];
    targetDir: string;
    execute: (op: 'copy' | 'move') => void;
  } | null>(null);

  useExternalFileDrop(ctx.bridge.isTauri(), target =>
    target.kind === 'canvas' && target.element === containerRef.current, async (paths, target, pos, entries) => {
    if (target.kind !== 'canvas') return;
    const world = screenToFlowPosition(pos);
    const byPath = new Map(entries?.map(entry=>[entry.path,entry])??[]);
    if (!entries) {
      const epoch = ctx.canvasState.getDocumentEpoch();
      try {
        const kinds = await ctx.bridge.invoke(IPC_COMMANDS.FS_DROP_KINDS, { paths });
        if (epoch !== ctx.canvasState.getDocumentEpoch() || target.element !== containerRef.current ||
            !target.element.isConnected || target.element.closest('[hidden], [inert]')) return;
        paths.forEach((path, i) => {
          if (kinds[i]) byPath.set(path, { path, name: path.split(/[\\/]/).pop() || path, isDir: kinds[i] === 'folder' });
        });
        if (byPath.size < paths.length) ctx.ui.pushToast('部分文件已失效或无法访问', 'warning');
        paths = paths.filter(path => byPath.has(path));
      } catch (error) {
        ctx.ui.pushToast(`无法读取拖入的文件：${String(error)}`, 'error');
        return;
      }
    }
    const created: CanvasItem[] = paths.map((rawPath, index) => {
      const normalized = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
      const title = normalized.split('/').pop() || rawPath;
      const source=byPath.get(rawPath);
      if(source?.isDir)return createFolderReferenceItem(rawPath,{x:world.x+index*28,y:world.y+index*28},{title:source.name,isRef:true,externalFolderReference:true,metadata:{externalDrop:true}});
      const isImage = /\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i.test(title);
      return {
        id: `ext-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
        kind: isImage ? 'image' : 'file',
        title,
        sourcePath: rawPath,
        archiveSource: null,
        mimeType: null,
        position: { x: Math.round(world.x + index * 28), y: Math.round(world.y + index * 28) },
        size: { width: isImage ? 196 : 180, height: isImage ? 140 : 88 },
        rotation: 0,
        zIndex: 10,
        parentGroupId: null,
        displayUrl: null,
        loadedLod: 'lod0',
        metadata: { externalDrop: true },
      };
    });
    if (created.length > 0) {
      ctx.emit('intent:add-items', { items: created, select: true });
      ctx.ui.pushToast(`已添加 ${created.length} 个文件引用到画布`, 'success', 1600);
    }
  });

  const { handleNodesChange, handleNodeDragStart, handleNodeDrag, handleNodeDragStop, handleConnect } =
    useCanvasDragSync({
      ctx,
      containerRef,
      getZoom,
      screenToFlowPosition,
      nodesRef,
      activeDragIdsRef,
      dragSnapCacheRef,
      dragPreviewRef,
      commitNodes,
      setGuides,
      setSelectedEdgeId,
      setDropTargetFolderId,
      onRequestFolderTransfer: setPendingNodeTransfer,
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
        screenX:event.screenX, screenY:event.screenY, shiftKey:event.shiftKey,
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

  const emitViewportChanged = useCallback(
    (rfViewport: RfViewport) => {
      if (!canMoveCamera() || !isFiniteFlowViewport(rfViewport)) return;
      const rect = containerRef.current?.getBoundingClientRect();
      const currentVp = ctx.canvasState.getState().viewport;
      const width = rect && rect.width > 0 ? rect.width : currentVp.width;
      const height = rect && rect.height > 0 ? rect.height : currentVp.height;
      ctx.canvasState.setViewport(toViewport(rfViewport, { width, height }));
    },
    [ctx, canMoveCamera],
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
      if (!canMoveCamera() || !isFiniteFlowViewport(rfViewport)) return;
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
    [emitViewportChanged, noteOverview, canMoveCamera],
  );

  const handleMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, rfViewport: RfViewport) => {
      if (!canMoveCamera() || !isFiniteFlowViewport(rfViewport)) return;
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
    [emitViewportChanged, noteOverview, canMoveCamera],
  );

  const { actions, gridTransfer, finishGridTransfer, handleLoadDemo, handleQuickAdd, handleWorkspaceDragOver, handleWorkspaceDrop } =
    useWorkspaceActions({
      ctx,
      containerRef,
      childDragCleanupRef,
      lazyThumbStore,
      dropTargetFolderId,
      focusedContainerId,
      focusedFolderBrowser:activeFocusedFolder,
      setFocusedFolderBrowser,
      openBrowsePath,
      singleSelectedId:state.selection.size===1?[...state.selection][0]!:null,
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

  const focusedContainerIdRef = useRef<string | null>(activeFocusedFolder?.itemId??focusedContainerId);
  const actionsRef = useRef(actions);
  useEffect(
    () =>
      ctx.ui.registerCanvasFileDrag((event, { item, sourceId, onPlaced }) => {
        actionsRef.current.startChildDrag(sourceId ?? '', item, event, onPlaced);
      }),
    [ctx],
  );
  useEffect(() => {
    focusedContainerIdRef.current = activeFocusedFolder?.itemId??focusedContainerId;
    actionsRef.current = actions;
  }, [actions, focusedContainerId, activeFocusedFolder]);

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
        label: '查看大图', icon: ImageIcon,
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
        label: '聚焦此文件夹', icon: EyeIcon,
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
        label: '浏览文件夹', icon: FolderOpenIcon,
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
        label: '定位到视图', icon: SearchIcon,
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
        label: '适应画布视图', icon: MinimizeIcon,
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

  return (
    <div className="fl-rf-workspace" data-testid="rf-workspace" data-relation-ports={showEdges ? 'on' : 'off'}>
      {/* Portal events bubble through React ancestors. Keep chrome outside stage drag/keyboard handlers. */}
      <ProjectCanvasCommands>
          <button
            type="button"
            className="fl-btn"
            title="搜索当前画布节点 / 便签 (Ctrl+F)"
            onClick={() => {
              setCanvasSearchOpen(true);
              setCanvasSearchIdx(0);
            }}
          >
            <SearchIcon size={13} />
            搜节点
          </button>
          <CommandMenu label="镜头书签" icon={<StarIcon size={14} />} popover>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 168, padding: 4 }}>
              {['1', '2', '3', '4', '5'].map((slot) => {
                const bookmarkKey = `filelane.cameraBookmarks.${state.rootPath ?? 'default'}`;
                return (
                  <div key={slot} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 12 }}>
                    <span>书签 {slot}</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className="fl-btn"
                        title={`保存当前视角到书签 ${slot} (Ctrl+Shift+${slot})`}
                        onClick={() => {
                          try {
                            const map = JSON.parse(localStorage.getItem(bookmarkKey) ?? '{}') as Record<
                              string,
                              { x: number; y: number; zoom: number }
                            >;
                            map[slot] = getViewport();
                            localStorage.setItem(bookmarkKey, JSON.stringify(map));
                            ctx.ui.pushToast(`已保存镜头书签 ${slot}`, 'info', 1200);
                          } catch {
                            // ignore storage errors
                          }
                        }}
                      >
                        <SaveIcon size={13} aria-hidden="true" />保存
                      </button>
                      <button
                        type="button"
                        className="fl-btn"
                        title={`跳转到书签 ${slot} (Alt+${slot})`}
                        onClick={() => {
                          try {
                            const map = JSON.parse(localStorage.getItem(bookmarkKey) ?? '{}') as Record<
                              string,
                              { x: number; y: number; zoom: number }
                            >;
                            const vp = map[slot];
                            if (vp) {
                              void setViewport(vp, { duration: 220 });
                              ctx.ui.pushToast(`已跳转至镜头书签 ${slot}`, 'info', 1200);
                            } else {
                              ctx.ui.pushToast(`书签 ${slot} 尚未保存`, 'warning', 1200);
                            }
                          } catch {
                            // ignore storage errors
                          }
                        }}
                      >
                        <CornerDownRightIcon size={13} aria-hidden="true" />跳转
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </CommandMenu>
          <button
            type="button"
            className="fl-btn"
            title="批量替换画布节点旧盘符/路径前缀"
            onClick={() => setRelinkOpen(true)}
          >
            <LinkIcon size={13} aria-hidden="true" />路径修复
          </button>
          {canDragToWindows(ctx.bridge) && state.selection.size > 0 &&
            Array.from(state.selection).every(id => {
              const item = state.items.get(id);
              return item && isDiskEntry(item);
            }) && (
              <button
                type="button"
                className="fl-btn"
                draggable
                title="按住拖到其他程序，或按 Alt 拖动文件卡片"
                onDragStart={event => {
                  event.preventDefault();
                  event.stopPropagation();
                  dragCanvasFiles(ctx, Array.from(state.selection, id => state.items.get(id)!));
                }}
              >
                <ExternalLinkIcon size={13} aria-hidden="true" />拖出原文件{state.selection.size > 1 ? ' × ' + state.selection.size : ''}
              </button>
            )}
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
            className="fl-btn"
            bridge={ctx.bridge}
            state={ctx.canvasState}
            ui={ctx.ui}
            items={canvasFileSelection(Array.from(state.selection, id => state.items.get(id))) ?? []}
            paths={Array.from(state.selection).flatMap((id) => {
              const path = state.items.get(id)?.sourcePath;
              return path ? [path] : [];
            })}
          />
          <button
            type="button"
            className={showEdges ? 'fl-btn is-active' : 'fl-btn'}
            aria-pressed={showEdges}
            title="切换关联线显隐"
            onClick={() => setShowEdges((v) => !v)}
          >
            <LinkIcon size={13} aria-hidden="true" />关联线
          </button>
          <button
            type="button"
            data-testid="toggle-selection-highlight"
            aria-label="选中高亮"
            aria-pressed={selectionHighlight}
            className={selectionHighlight ? 'fl-btn is-active' : 'fl-btn'}
            title={selectionHighlight ? '关闭选中血缘高亮和无关节点淡化' : '开启选中血缘高亮和无关节点淡化'}
            onClick={() => setSelectionHighlight((value) => !value)}
          >
            <EyeIcon size={13} aria-hidden="true" />选中高亮
          </button>
          {lineagePanelApi && (
            <button
              type="button"
              data-testid="toggle-bottom-lineage"
              aria-pressed={lineagePanelSnap.open}
              className={
                lineagePanelSnap.open ? 'fl-btn is-active' : 'fl-btn'
              }
              title="打开/关闭底部关联面板（上下游、目录配对与临时对照）"
              onClick={() => lineagePanelApi?.toggle()}
            >
              <NetworkIcon size={13} aria-hidden="true" />关联
              {lineagePanelSnap.compareIds.length > 0
                ? ` · ${lineagePanelSnap.compareIds.length}`
                : ''}
            </button>
          )}
          {(focusedContainerId ||
            intelApi?.getActiveMaterialLens?.() ||
            overlays.lineage.active) && (
            <button
              type="button"
              className="fl-btn"
              onClick={() => {
                if (focusedContainerId) {
                  actions.exitFocus();
                }
                intelApi?.setActiveMaterialLens?.(null);
                if (overlays.lineage.active) ctx.canvasState.setSelection([]);
              }}
            >
              <XIcon size={13} aria-hidden="true" />清除全部高亮与聚焦
            </button>
          )}
          <div className="fl-project-legend fl-rf-legend">
            <CommandMenu label={`图例 · ${activeProfile.label}`} icon={<InfoIcon size={14} />} name="连线图例、智能路由与交互预设" popover>
            <div className="fl-rf-legend-content">
              <div className="fl-rf-legend-title">连线</div>
              {SMART_ROUTING_LEGEND.map(({ kind, routing }) => (
                <div key={kind} className="fl-rf-legend-row" data-relation-kind={kind}>
                  <span
                    className="fl-rf-legend-swatch"
                    style={{ background: RELATION_KIND_COLORS[kind] }}
                  />
                  <span className="fl-rf-legend-kind">{kind}</span>
                  <span className="fl-rf-legend-routing">
                    {hasExplicitEdgeAppearance ? edgeRouteLabel(edgeAppearance.route) : smartRouting ? routing : '平滑阶梯'}
                  </span>
                </div>
              ))}
              <button
                type="button"
                className="fl-rf-legend-toggle"
                data-smart-routing={smartRouting ? 'on' : 'off'}
                title={hasExplicitEdgeAppearance ? '顶部选择原有默认后可切换智能布线' : '切换智能连线路由'}
                disabled={hasExplicitEdgeAppearance}
                onClick={() => setSmartRouting((value) => !value)}
              >
                <NetworkIcon size={13} aria-hidden="true" />{hasExplicitEdgeAppearance ? '使用顶部指定样式' : smartRouting ? '智能路由：开启' : '智能路由：关闭'}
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
                      <SettingsIcon size={11} aria-hidden="true" />{profile.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            </CommandMenu>
          </div>
      </ProjectCanvasCommands>
      <div
        className="fl-rf-stage"
        ref={containerRef}
        onDoubleClickCapture={(event) => {
          const id = folderFitTarget(event.target);
          if (!id) return;
          // Intercept before the canvas zooms around the pointer.
          event.stopPropagation();
          event.preventDefault();
          void fitView({ nodes: [{ id }], padding: 0.15, duration: 240 });
        }}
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
        data-drop-canvas="true"
        tabIndex={-1}
        onKeyDown={handleCanvasKeyDown}
        data-isolated-lineage={(selectionHighlight && state.relations.size === 0 && overlays.lineage.active) || undefined}
        onDragOver={handleWorkspaceDragOver}
        onDrop={handleWorkspaceDrop}
      >
        <NoteOverviewContext.Provider value={noteOverview}>
        <WorkspaceActionsContext.Provider value={actions}>
          <ReactFlow<CanvasFlowNode, CanvasFlowEdge>
            nodesConnectable={showEdges}
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            connectionLineType={previewConnectionLineType(edgeAppearance.route)}
            connectionLineStyle={edgeAppearance.dashed ? DASHED_CONNECTION_STYLE : undefined}
            onlyRenderVisibleElements
            onNodesChange={handleNodesChange}
            onNodeDragStart={handleNodeDragStart}
            onNodeDrag={handleNodeDrag}
            onNodeDragStop={handleNodeDragStop}
            onNodesDelete={handleNodesDelete}
            onEdgesDelete={handleEdgesDelete}
            onEdgeClick={handleEdgeClick}
            onEdgeContextMenu={handleEdgeContextMenu}
            onNodeClick={handleNodeClick}
            onNodeContextMenu={handleNodeContextMenu}
            onSelectionContextMenu={(event,selected)=>{
              event.preventDefault();
              if(selected.length)ctx.ui.openContextMenu({
                x:event.clientX,y:event.clientY,screenX:event.screenX,screenY:event.screenY,shiftKey:event.shiftKey,
                targetIds:selected.map(node=>node.id),targetKind:'node',
              });
            }}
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
            deleteKeyCode={activeFocusedFolder?null:['Backspace', 'Delete']}
            defaultViewport={safeFlowViewport(state.viewport)}
            proOptions={{ hideAttribution: true }}
          >
            <CameraDecorations />
            <CanvasControls />
            <GuideLayer ref={guideSetter} />
            <ViewportPortal>
              {ui.canvasOverlays.map(({ id, space, component: Layer }) =>
                space === 'world' ? <Layer key={id} ctx={ctx} canvas={canvas} /> : null,
              )}
            </ViewportPortal>
            {focusedContainerId ? (
              <Panel position="top-center" className="fl-rf-focus-banner nodrag nopan">
                <span>
                  正在聚焦：
                  <strong>
                    {state.items.get(focusedContainerId)?.title ??
                      focusedContainerId}
                  </strong>
                </span>
                <button
                  type="button"
                  className="fl-rf-focus-exit"
                  onClick={() => {
                    actions.exitFocus();
                  }}
                >
                  <XIcon size={13} aria-hidden="true" />退出聚焦 (Esc)
                </button>
              </Panel>
            ) : null}
          </ReactFlow>
        </WorkspaceActionsContext.Provider>
        </NoteOverviewContext.Provider>
        <FolderPlacementLayer ctx={ctx} screenToFlowPosition={screenToFlowPosition} />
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
                <h2 className="m-0 text-base font-semibold text-foreground">
                  开始搭建你的空间画布
                </h2>
                <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                  添加文件夹与节点，拖拽圆点即可建立关系连线。
                  {canDragToWindows(ctx.bridge) && '把文件卡片拖到窗口外，或按住 Alt 拖到其他程序，原文件保留在原位置。'}
                  {ctx.bridge.isTauri() && '拖入文件夹移动文件，按住 Ctrl 拖入可复制。'}按{' '}
                  <kbd className="rounded border border-border bg-popover px-1 py-0.5 font-mono text-[10px]">
                    Ctrl+K
                  </kbd>{' '}
                  搜索{previewKey !== 'off' && <>，按{' '}
                    <kbd className="rounded border border-border bg-popover px-1 py-0.5 font-mono text-[10px]">
                      {previewKey}
                    </kbd>{' '}预览</>}。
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
            onFileMenu={actions.openFolderMenu}
            onDragFile={actions.startChildDrag}
            onPinRef={(sourceFolderId, child) => actions.pinRefCard(sourceFolderId, child)}
            onOpenLightbox={(child) => setLightboxItem(child)}
          />
        ) : null}

        {activeFocusedFolder?<FolderBrowserOverlay key={activeFocusedFolder.epoch+'|'+activeFocusedFolder.itemId+'|'+activeFocusedFolder.path}
          ctx={ctx} request={activeFocusedFolder} onClose={()=>setFocusedFolderBrowser(null)}/>:null}
        {gridTransfer ? <FolderGridTransfer request={gridTransfer} finish={finishGridTransfer}/> : null}
        {pendingNodeTransfer ? (
          <FolderGridTransfer
            request={{
              sourceId: '',
              targetId: '',
              sourceDir: '',
              paths: pendingNodeTransfer.paths,
              targetDir: pendingNodeTransfer.targetDir,
              root: state.rootPath,
              project: currentEpoch,
              sourceCurrent: () => true,
            }}
            finish={(op) => {
              const req = pendingNodeTransfer;
              setPendingNodeTransfer(null);
              if (op) req.execute(op);
            }}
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
                  : childDragGhost.paneHint ?? (childDragGhost.canDrop ? '松开创建引用卡' : '拖到画布空白处')}
              </span>
            </div>
          </div>
        ) : null}

        {rejection ? (
          <div className="fl-rf-rejection" role="status" data-testid="connection-rejected">
            连接被拒绝：{rejection}
          </div>
        ) : null}
        {relinkOpen ? (
          <div
            className="fl-bw-modal-backdrop nodrag nopan"
            onClick={() => setRelinkOpen(false)}
          >
            <div
              className="fl-bw-modal"
              role="dialog"
              aria-modal="true"
              aria-label="批量修复路径前缀"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') setRelinkOpen(false);
              }}
            >
              <h3>批量修复路径前缀</h3>
              <label style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                旧路径前缀
                <input
                  type="text"
                  placeholder="例如 D:\素材"
                  value={relinkOld}
                  onChange={(e) => setRelinkOld(e.target.value)}
                  style={{ width: '100%', marginTop: 4 }}
                />
              </label>
              <label style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                新路径前缀
                <input
                  type="text"
                  placeholder="例如 E:\素材"
                  value={relinkNew}
                  onChange={(e) => setRelinkNew(e.target.value)}
                  style={{ width: '100%', marginTop: 4 }}
                />
              </label>
              <small>将更新 {relinkPreview.length} 个匹配节点</small>
              <div className="fl-bw-modal-actions">
                <button type="button" onClick={() => setRelinkOpen(false)}>
                  <XIcon size={13} aria-hidden="true" />取消
                </button>
                <button
                  type="button"
                  className="is-primary"
                  disabled={relinkPreview.length === 0}
                  onClick={() => {
                    ctx.canvasState.commitGraph({ patches: relinkPreview });
                    ctx.ui.pushToast(`已重定位 ${relinkPreview.length} 个节点路径`, 'success', 1800);
                    setRelinkOpen(false);
                  }}
                >
                  <CheckIcon size={13} aria-hidden="true" />应用替换
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {canvasSearchOpen ? (
          <div
            role="dialog"
            aria-label="画布节点搜索"
            className="nodrag nopan"
            style={{
              position: 'absolute',
              top: 12,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 50,
              width: 'min(360px, 86vw)',
              borderRadius: 8,
              border: '1px solid var(--border, rgba(128,128,128,0.3))',
              background: 'var(--card, #1e1e24)',
              color: 'var(--foreground, #eee)',
              boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
              padding: 8,
            }}
          >
            <input
              autoFocus
              type="search"
              placeholder="搜索当前画布节点 / 便签… (Esc 关闭)"
              value={canvasSearchQuery}
              onChange={(e) => {
                setCanvasSearchQuery(e.target.value);
                setCanvasSearchIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setCanvasSearchOpen(false);
                } else if (e.key === 'ArrowDown' && canvasSearchMatches.length > 0) {
                  e.preventDefault();
                  setCanvasSearchIdx((prev) => (prev + 1) % canvasSearchMatches.length);
                } else if (e.key === 'ArrowUp' && canvasSearchMatches.length > 0) {
                  e.preventDefault();
                  setCanvasSearchIdx(
                    (prev) => (prev - 1 + canvasSearchMatches.length) % canvasSearchMatches.length,
                  );
                } else if (e.key === 'Enter' && canvasSearchMatches.length > 0) {
                  const target = canvasSearchMatches[Math.min(canvasSearchIdx, canvasSearchMatches.length - 1)];
                  if (target) {
                    e.preventDefault();
                    ctx.canvasState.setSelection([target.id], false);
                    void fitView({ nodes: [{ id: target.id }], padding: 0.35, duration: 220 });
                    setCanvasSearchOpen(false);
                  }
                }
              }}
              style={{ width: '100%', padding: '5px 8px', borderRadius: 4, fontSize: 12 }}
            />
            {canvasSearchMatches.length > 0 && (
              <div style={{ maxHeight: 220, overflow: 'auto', marginTop: 6 }}>
                {canvasSearchMatches.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      ctx.canvasState.setSelection([item.id], false);
                      void fitView({ nodes: [{ id: item.id }], padding: 0.35, duration: 220 });
                      setCanvasSearchOpen(false);
                    }}
                    style={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'left',
                      padding: '4px 6px',
                      borderRadius: 4,
                      fontSize: 12,
                      background:
                        idx === Math.min(canvasSearchIdx, canvasSearchMatches.length - 1)
                          ? 'var(--accent, rgba(128,128,128,0.22))'
                          : 'transparent',
                    }}
                  >
                    <div className="truncate fl-rf-icon-field"><NodeKindIcon kind={item.kind} size={13} />{item.title}</div>
                    {item.sourcePath && (
                      <small className="truncate" style={{ display: 'block', opacity: 0.65 }}>
                        {item.sourcePath}
                      </small>
                    )}
                  </button>
                ))}
              </div>
            )}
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
