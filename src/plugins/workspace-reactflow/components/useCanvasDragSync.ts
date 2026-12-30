import { collectionTarget, collectReferenceItems } from '@core/file-tools/collectionDrop';
import { getFolderWorkbench } from './useFolderWorkbench';
import { canvasTransfer } from '@core/file-tools/transfer';
import { syncDisk } from '../../../core/file-tools/sync';
import { createDragPreview, type DragPreview } from './dragPreview';
import {
  useCallback,
  useRef,
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { OnConnect, OnNodeDrag, OnNodesChange } from '@xyflow/react';
import { canDragToWindows, dragCanvasFiles, wantsWindowsDrag } from '@core/file-tools/nativeDrag';
import { isDiskEntry } from '@shared/diskEntry';
import { useDragCancellation } from './useDragCancellation';
import { useDragVisualFrame } from './useDragVisualFrame';
import type { Context } from 'cordis';
import type { AssistGuide } from '@core/services/assist.service';
import type { CanvasItem, CanvasRelation, Point2D } from '@shared/domain';
import { computeReparents, type MovedNodeSnapshot } from '../logic/groups';
import { snapDragPositions, type SnapRect, type SnapSize } from '../logic/snap';
import type { CanvasFlowNode } from '../types';
import { SNAP_THRESHOLD, resolveNodeSize, type NodeRect } from './workspaceHelpers';

export interface DragSnapCache {
  dragIdsKey: string;
  sizesById: Map<string, SnapSize>;
  others: SnapRect[];
  folderRects: Array<{ id: string; rect: NodeRect }>;
}

export interface UseCanvasDragSyncParams {
  containerRef?: { readonly current: HTMLDivElement | null };
  getZoom?: () => number;
  screenToFlowPosition?: (point:Point2D)=>Point2D;
  ctx: Context;
  nodesRef: MutableRefObject<CanvasFlowNode[]>;
  activeDragIdsRef: MutableRefObject<Set<string>>;
  dragSnapCacheRef: MutableRefObject<DragSnapCache | null>;
  dragPreviewRef?: MutableRefObject<DragPreview | null>;
  commitNodes: (next: CanvasFlowNode[]) => void;
  setGuides: Dispatch<SetStateAction<AssistGuide[]>>;
  setSelectedEdgeId: Dispatch<SetStateAction<string | null>>;
  setDropTargetFolderId: Dispatch<SetStateAction<string | null>>;
  onRequestFolderTransfer?: (req: {
    paths: string[];
    targetDir: string;
    execute: (op: 'copy' | 'move') => void;
  }) => void;
}

function replacePreview(ref: MutableRefObject<DragPreview | null>, value: DragPreview | null) {
  ref.current = value;
}

export function useCanvasDragSync({
  containerRef,
  getZoom,
  screenToFlowPosition,
  ctx,
  nodesRef,
  activeDragIdsRef,
  dragSnapCacheRef,
  dragPreviewRef,
  commitNodes,
  setGuides,
  setSelectedEdgeId,
  setDropTargetFolderId,
  onRequestFolderTransfer,
}: UseCanvasDragSyncParams) {
  const localPreview = useRef<DragPreview | null>(null);
  const previewRef = dragPreviewRef ?? localPreview;
  const stopEchoGeneration = useRef(0);
  const dragDocument = useRef(-1);
  const previewRelations = useRef<ReadonlyMap<string, CanvasRelation> | null>(null);
  const clearPreview = useCallback(() => {
    previewRef.current?.clear();
    replacePreview(previewRef, null);
    previewRelations.current = null;
  }, [previewRef]);
  useEffect(
    () => () => {
      stopEchoGeneration.current += 1;
      clearPreview();
    },
    [clearPreview],
  );
  const { queueVisualFrame, clearGuides } = useDragVisualFrame({
    ctx,
    setGuides,
    setDropTargetFolderId,
  });

  const { beginDrag, finishDrag, filterCancelledChanges, cancelDrag } = useDragCancellation({
    ctx,
    nodesRef,
    activeDragIdsRef,
    dragSnapCacheRef,
    commitNodes,
    clearPreview,
    clearGuides,
    setDropTargetFolderId,
  });

  const handleNodesChange: OnNodesChange<CanvasFlowNode> = useCallback(
    (changes) => {
      const prev = nodesRef.current;
      changes = filterCancelledChanges(changes);
      if (changes.isEmpty()) return;
      const positionChanges = changes.getByType('position');
      const draggingChanges = positionChanges.filter(
        (change) => change.dragging === true && change.position !== undefined,
      );

      if (draggingChanges.length > 0) {
        const rawPositions = new Map<string, Point2D>();
        const draggedIds = new Set<string>();
        let dragIdsKey = '';
        for (const change of draggingChanges) {
          if (!change.position) {
            continue;
          }
          draggedIds.add(change.id);
          dragIdsKey += `${change.id}|`;
          rawPositions.set(change.id, change.position);
        }

        // Reuse static snap target rects & folder hitboxes across 60fps drag frames
        // instead of scanning all nodes and allocating Maps on every pointermove.
        let cache = dragSnapCacheRef.current;
        if (!cache || cache.dragIdsKey !== dragIdsKey) {
          clearPreview();
          const only = draggingChanges[0];
          if (only && draggedIds.size === 1 && containerRef?.current && getZoom) {
            const node = prev.find((n) => n.id === only.id);
            const relations = ctx.canvasState.getState().relations;
            // A collapsed group may own proxy edges without appearing in the
            // persisted endpoints. Containers keep the regular controlled path.
            if (
              node &&
              node.data.item.kind !== 'folder' &&
              node.data.item.kind !== 'group' &&
              !Array.from(relations.values()).some(
                (r) => r.sourceId === only.id || r.targetId === only.id,
              )
            ) {
              replacePreview(previewRef, createDragPreview(containerRef.current, node, getZoom()));
              if (previewRef.current) previewRelations.current = relations;
            }
          }
          const sizesById = new Map<string, SnapSize>();
          const others: SnapRect[] = [];
          const folderRects: Array<{ id: string; rect: NodeRect }> = [];
          for (const node of prev) {
            const size = resolveNodeSize(node);
            if (draggedIds.has(node.id)) {
              sizesById.set(node.id, size);
              continue;
            }
            const rect: NodeRect = {
              x: node.position.x,
              y: node.position.y,
              width: size.width,
              height: size.height,
            };
            if (node.data.item.metadata.swimlane === true) {
              continue;
            }
            others.push(rect);
            if (node.data.item.kind === 'folder' || node.data.item.kind === 'group') {
              folderRects.push({ id: node.id, rect });
            }
          }
          Object.freeze(others);
          cache = { dragIdsKey, sizesById, others, folderRects };
          dragSnapCacheRef.current = cache;
        }

        const assist = ctx.assist;
        const snap = snapDragPositions({
          rawPositions,
          sizes: cache.sizesById,
          others: cache.others,
          computeGuides: (moving, rects, threshold) =>
            assist.computeGuides(moving, rects, threshold),
          threshold: SNAP_THRESHOLD,
        });
        activeDragIdsRef.current = draggedIds;

        // Detect hovered folder target.
        let hoverFolderId: string | null = null;
        const firstDrag = draggingChanges[0];
        if (firstDrag?.position) {
          const dragSize = cache.sizesById.get(firstDrag.id) ?? { width: 160, height: 100 };
          const cx = firstDrag.position.x + dragSize.width / 2;
          const cy = firstDrag.position.y + dragSize.height / 2;
          if (cache.folderRects.length > 0) {
            for (const candidate of cache.folderRects) {
              const { rect } = candidate;
              if (
                cx >= rect.x &&
                cx <= rect.x + rect.width &&
                cy >= rect.y &&
                cy <= rect.y + rect.height
              ) {
                hoverFolderId = candidate.id;
                break;
              }
            }
          }
        }
        const dragPositions: Array<{ id: string; position: Point2D }> = [];
        for (const [id, position] of snap.positions) {
          dragPositions.push({ id, position });
        }
        const floating = previewRef.current;
        const target = floating && snap.positions.get(floating.id);
        const currentRelations = ctx.canvasState.getState().relations;
        const newConnection =
          floating &&
          previewRelations.current !== currentRelations &&
          Array.from(currentRelations.values()).some(
            (relation) => relation.sourceId === floating.id || relation.targetId === floating.id,
          );
        if (floating && !newConnection) previewRelations.current = currentRelations;
        if (
          !floating ||
          !target ||
          !getZoom ||
          newConnection ||
          changes.toArray().length !== 1 ||
          !floating.move(target, getZoom())
        ) {
          clearPreview();
          const next = changes.applyTo(prev).map((node) => {
            const position = snap.positions.get(node.id);
            return position ? { ...node, position, dragging: true } : node;
          });
          commitNodes(next);
        }
        queueVisualFrame({
          positions: dragPositions,
          guides: snap.guides,
          folderId: hoverFolderId,
        });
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
        const floating = previewRef.current;
        clearPreview();
        const prevById = new Map(prev.map((n) => [n.id, n]));
        const applied = changes.applyTo(prev);
        const next = applied.map((node) => {
          if (!activeIds.has(node.id)) {
            return node;
          }
          const before = prevById.get(node.id);
          return {
            ...node,
            position:
              floating?.id === node.id
                ? floating.position
                : before
                  ? { ...before.position }
                  : node.position,
            dragging: false,
          };
        });
        const settled = next.map((node) =>
          activeIds.has(node.id) && node.dragging ? { ...node, dragging: false } : node,
        );
        activeDragIdsRef.current = new Set();
        dragSnapCacheRef.current = null;
        clearGuides();
        commitNodes(settled);
        // XYFlow also emits dragging:false when it internally aborts a
        // gesture (e.g. multitouch) and does NOT invoke onNodeDragStop then.
        // Its real stop follows synchronously; otherwise restore the core.
        const generation = ++stopEchoGeneration.current;
        queueMicrotask(() => {
          if (stopEchoGeneration.current !== generation) return;
          stopEchoGeneration.current += 1;
          const items = ctx.canvasState.getState().items;
          commitNodes(
            nodesRef.current.flatMap((node) => {
              if (!activeIds.has(node.id)) return [node];
              const item = items.get(node.id);
              return item ? [{ ...node, position: { ...item.position }, dragging: false }] : [];
            }),
          );
          setDropTargetFolderId(null);
          ctx.emit('canvas:drag-positions', { positions: [] });
        });
        return;
      }

      const applied = changes.applyTo(prev);
      const dimensionChanges = changes.getByType('dimensions');
      let resizingById: Map<string, { width: number; height: number }> | null = null;
      for (const change of dimensionChanges) {
        if (change.dimensions && (change.resizing === true || change.setAttributes === true)) {
          if (!resizingById) {
            resizingById = new Map();
          }
          resizingById.set(change.id, change.dimensions);
        }
      }
      if (resizingById) {
        commitNodes(
          applied.map((node) => {
            const dims = resizingById.get(node.id);
            if (!dims) {
              return node;
            }
            return {
              ...node,
              width: dims.width,
              height: dims.height,
              style: {
                ...node.style,
                width: dims.width,
                height: dims.height,
              },
            };
          }),
        );
        return;
      }

      commitNodes(applied);
    },
    [
      clearGuides,
      clearPreview,
      filterCancelledChanges,
      containerRef,
      getZoom,
      previewRef,
      commitNodes,
      ctx,
      nodesRef,
      activeDragIdsRef,
      dragSnapCacheRef,
      setDropTargetFolderId,
      queueVisualFrame,
    ],
  );

  const handleNodeDragStart: OnNodeDrag<CanvasFlowNode> = useCallback(
    (_event, startNode, draggedNodes) => {
      dragDocument.current = ctx.canvasState.getDocumentEpoch();
      const started = draggedNodes.length > 0 ? draggedNodes : startNode ? [startNode] : [];
      const ids = new Set<string>();
      for (const node of started) {
        ids.add(node.id);
      }
      stopEchoGeneration.current += 1;
      clearPreview();
      beginDrag();
      activeDragIdsRef.current = ids;
      dragSnapCacheRef.current = null;
      setSelectedEdgeId(null);
      clearGuides();
      // Suspend pending autosave before the first expensive drag frame.
      ctx.emit('canvas:drag-positions', {
        positions: started.map((node) => ({ id: node.id, position: node.position })),
      });
    },
    [
      ctx,
      beginDrag,
      clearPreview,
      clearGuides,
      activeDragIdsRef,
      dragSnapCacheRef,
      setSelectedEdgeId,
    ],
  );

  const handleNodeDrag: OnNodeDrag<CanvasFlowNode> = useCallback((event,node,draggedNodes)=>{
    const service=getFolderWorkbench(ctx);
    if (activeDragIdsRef.current.size && !('touches' in event) &&
        wantsWindowsDrag(event) && canDragToWindows(ctx.bridge)) {
      const items = ctx.canvasState.getState().items;
      const dragged = Array.from(activeDragIdsRef.current, id => items.get(id));
      if (dragged.every((item): item is CanvasItem => !!item) && dragged.some(isDiskEntry)) {
        cancelDrag();
        service?.cancelDrag();
        // OLE takes mouse capture. Finish D3's active mouse gesture now so
        // automatic panning and its window listeners cannot outlive the drag.
        // Cancellation above discards both the final position echo and stop.
        window.dispatchEvent(new MouseEvent('mouseup', {
          view: event.view, clientX: event.clientX, clientY: event.clientY, button: 0,
        }));
        dragCanvasFiles(ctx, dragged);
        return;
      }
    }
    if(!service||!screenToFlowPosition||draggedNodes.length>1||node.data.item.kind!=='folder')return;
    const touch='touches' in event?event.touches[0]:event;
    if(!touch)return;
    const b=containerRef?.current?.getBoundingClientRect();
    if(b&&(touch.clientX<b.left||touch.clientX>b.right||touch.clientY<b.top||touch.clientY>b.bottom)){service.cancelDrag();return;}
    service.previewDrag(node.data.item,screenToFlowPosition({x:touch.clientX,y:touch.clientY}));
  },[ctx,screenToFlowPosition,containerRef,activeDragIdsRef,cancelDrag]);

  const handleNodeDragStop: OnNodeDrag<CanvasFlowNode> = useCallback(
    (_event, node, draggedNodes) => {
      stopEchoGeneration.current += 1;
      const cancelled = finishDrag();
      activeDragIdsRef.current = new Set();
      dragSnapCacheRef.current = null;
      setDropTargetFolderId(null);
      clearGuides();
      const floating = previewRef.current;
      clearPreview();
      if (cancelled) {
        getFolderWorkbench(ctx)?.cancelDrag();
        ctx.emit('canvas:drag-positions', { positions: [] });
        return;
      }
      const rawList = draggedNodes.length > 0 ? draggedNodes : node ? [node] : [];
      if (rawList.length === 0) {
        ctx.emit('canvas:drag-positions', { positions: [] });
        return;
      }
      const service=getFolderWorkbench(ctx);
      const stopPoint='changedTouches' in _event?_event.changedTouches[0]:_event;
      const archiveTarget = stopPoint && collectionTarget(document.elementFromPoint?.(stopPoint.clientX, stopPoint.clientY));
      if (archiveTarget) {
        service?.cancelDrag();
        if (dragDocument.current !== ctx.canvasState.getDocumentEpoch()) {
          ctx.emit('canvas:drag-positions', {positions: []});
          return;
        }
        const stable = ctx.canvasState.getState().items;
        const ids = new Set(rawList.map(n => n.id));
        commitNodes(nodesRef.current.map(n => {
          const item = stable.get(n.id);
          return item && ids.has(n.id) ? {...n,position:item.position,dragging:false} : n;
        }));
        ctx.emit('canvas:drag-positions',{positions:[]});
        const files = rawList.map(n=>stable.get(n.id)).filter((item):item is CanvasItem=>!!item).filter(isDiskEntry);
        if(files.length===rawList.length) collectReferenceItems(ctx,archiveTarget,files.map(item=>({path:item.sourcePath,name:item.title,isDir:item.kind==='folder'})),'project');
        else ctx.ui.pushToast('只能收录真实的项目文件或文件夹','warning');
        return;
      }
      if(rawList.length===1&&stopPoint&&screenToFlowPosition&&service&&rawList[0]?.data.item.kind==='folder'){
        const point=screenToFlowPosition({x:stopPoint.clientX,y:stopPoint.clientY});
        const b=containerRef?.current?.getBoundingClientRect();
        if((!b||stopPoint.clientX>=b.left&&stopPoint.clientX<=b.right&&stopPoint.clientY>=b.top&&stopPoint.clientY<=b.bottom)&&service.isDropRegion(point)){
          const accepted=service.dropDrag(rawList[0].data.item,point);
          if(!accepted){
            const stable=ctx.canvasState.getState().items.get(rawList[0].id);
            if(stable)commitNodes(nodesRef.current.map(n=>n.id===stable.id?{...n,position:stable.position,dragging:false}:n));
          }
          ctx.emit('canvas:drag-positions',{positions:[]});return;
        }
      }
      service?.cancelDrag();
      const localById = new Map(nodesRef.current.map((n) => [n.id, n]));
      const moves = rawList.map((n) => {
        const local = localById.get(n.id);
        const position =
          floating?.id === n.id ? floating.position : local ? local.position : n.position;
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
        const extraPatches: Array<{ id: string } & Partial<CanvasItem>> = [];
        const patchById = new Map<string, { id: string } & Partial<CanvasItem>>();
        const copy = ctx.bridge.isTauri() && _event?.ctrlKey === true;
        const moveOps: Array<{
          oldLinks: string[];
          itemId: string;
          title: string;
          sourcePath: string;
          targetDir: string;
          targetFolderId: string;
          targetTitle: string;
          oldFolderId: string | null;
        }> = [];

        const normalizeDirPath = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '');
        const parentDirOf = (p: string): string => {
          const norm = normalizeDirPath(p);
          const idx = norm.lastIndexOf('/');
          return idx > 0 ? norm.slice(0, idx) : '';
        };
        const queuePatch = (patch: { id: string } & Partial<CanvasItem>) => {
          const existing = patchById.get(patch.id);
          if (existing) {
            Object.assign(existing, patch);
          } else {
            patchById.set(patch.id, patch);
            extraPatches.push(patch);
          }
        };

        for (const r of reparents) {
          const item = fresh.items.get(r.id);
          if (!item) {
            continue;
          }
          const targetContainer = r.parentGroupId ? fresh.items.get(r.parentGroupId) : undefined;
          const isFolderDrop = targetContainer?.kind === 'folder';


          // Track the previous folder linked to this node (via ref metadata,
          // parentGroupId, or an incoming folder `contains`/`reference` edge).
          let oldFolderId: string | null =
            typeof item.metadata.refSourceFolder === 'string' &&
            item.metadata.refSourceFolder.length > 0
              ? item.metadata.refSourceFolder
              : item.parentGroupId;
          const hadRefEdge = item.metadata.isRef === true;

          const oldLinks: string[] = [];
          // Remove previous folder `contains` and folder `reference` edges pointing to this node.
          for (const [relId, rel] of Array.from(nextRelations.entries())) {
            if (rel.targetId !== r.id) {
              continue;
            }
            const sourceItem = fresh.items.get(rel.sourceId);
            if (!sourceItem || (sourceItem.kind !== 'folder' && sourceItem.kind !== 'group')) {
              continue;
            }
            const isFolderLink =
              rel.kind === 'contains' ||
              (isFolderDrop &&
                rel.kind === 'reference' &&
                (rel.label === '引用' || rel.sourceId === oldFolderId));
            if (isFolderLink) {
              if (!oldFolderId && sourceItem.kind === 'folder') {
                oldFolderId = sourceItem.id;
              }
              oldLinks.push(relId);
            }
          }

          if (
            isFolderDrop &&
            targetContainer.sourcePath &&
            item.sourcePath &&
            (copy || oldFolderId !== targetContainer.id)
          ) {
            // Wait for disk success before changing ownership, paths or edges.
            queuePatch({ id: item.id, position: item.position });
            moveOps.push({
              oldLinks,
              itemId: item.id,
              title: item.title,
              sourcePath: item.sourcePath,
              targetDir: targetContainer.sourcePath,
              targetFolderId: targetContainer.id,
              targetTitle: targetContainer.title,
              oldFolderId,
            });
            continue;
          }
          for (const link of oldLinks) {
            nextRelations.delete(link);
            relationsChanged = true;
          }
          if (targetContainer) {
            const isSameFolder = oldFolderId !== null && oldFolderId === targetContainer.id;
            const nextEdgeKind = isFolderDrop && hadRefEdge ? 'reference' : 'contains';
            const newRelId =
              nextEdgeKind === 'reference'
                ? `rel-ref-${targetContainer.id}-${r.id}`
                : `rel-contains-${targetContainer.id}-${r.id}`;
            nextRelations.set(newRelId, {
              id: newRelId,
              sourceId: targetContainer.id,
              targetId: r.id,
              kind: nextEdgeKind,
              label: nextEdgeKind === 'reference' ? '引用' : null,
            });
            relationsChanged = true;

            if (isFolderDrop) {
              // Keep the canvas node visibly displayed at its original position
              // on the canvas — only switch its connecting edge to the new folder!
              queuePatch({
                id: item.id,
                parentGroupId: null,
                position: { x: item.position.x, y: item.position.y },
                metadata: {
                  ...item.metadata,
                  refSourceFolder: targetContainer.id,
                },
              });

              // Also relocate a materialized original child item (for demo/virtual
              // folders) so the old folder immediately drops it and the target
              // folder displays it.
              if (
                !isSameFolder &&
                typeof item.metadata.refOf === 'string' &&
                item.metadata.refOf !== item.id
              ) {
                const origChild = fresh.items.get(item.metadata.refOf);
                if (origChild && origChild.parentGroupId !== targetContainer.id) {
                  queuePatch({
                    id: origChild.id,
                    parentGroupId: targetContainer.id,
                  });
                }
              }
            }
          }
        }

        const patches: Array<{ id: string } & Partial<CanvasItem>> = [];
        for (const m of moves) {
          const override = patchById.get(m.id);
          if (override) {
            patches.push(override);
            patchById.delete(m.id);
            continue;
          }
          if (reparentById.has(m.id)) {
            patches.push({
              id: m.id,
              position: m.position,
              parentGroupId: reparentById.get(m.id) ?? null,
            });
          } else {
            patches.push({ id: m.id, position: m.position });
          }
        }
        for (const rest of extraPatches) {
          if (patchById.has(rest.id)) {
            patches.push(rest);
          }
        }
        ctx.canvasState.commitGraph({
          patches,
          ...(relationsChanged ? { relations: nextRelations } : {}),
        });

        // Actually move local files on disk (or update simulated web index) when moved into another folder.
        const runMoveOp = (op: (typeof moveOps)[number], isCopy: boolean) => {
          const verb = isCopy ? '复制' : '移动';
          const moveTaskId = ctx.tasks.startTask({
            category: isCopy ? 'copy' : 'move',
            title: `${verb}文件 · ${op.title}`,
            detail: `${verb}至「${op.targetTitle}」`,
            total: 1,
          });
          const request = { sourcePath: op.sourcePath, targetDir: op.targetDir };
          const operation =
            ctx.bridge.isTauri() && /Win/i.test(navigator.platform)
              ? canvasTransfer(ctx.bridge, ctx.tasks, moveTaskId, op.sourcePath, op.targetDir, isCopy)
              : isCopy
                ? ctx.bridge
                    .invoke('fs:copy-entry', request)
                    .then(({ newPath }) => ({ newPath, moved: true, simulated: false }))
                : ctx.bridge.invoke('fs:move-entry', request);
          void operation
            .then((res) => {
              if (res.moved) {
                const latest = ctx.canvasState.getState();
                const refreshPatches: Array<{ id: string } & Partial<CanvasItem>> = [];
                const current = latest.items.get(op.itemId);
                const relations = new Map(latest.relations);
                if (!isCopy && current?.sourcePath === op.sourcePath) {
                  const linked = latest.items.has(op.targetFolderId);
                  refreshPatches.push({
                    id: current.id,
                    sourcePath: res.newPath,
                    parentGroupId: null,
                    metadata: {
                      ...current.metadata,
                      refSourceFolder: linked ? op.targetFolderId : null,
                    },
                  });
                  for (const id of op.oldLinks) relations.delete(id);
                  if (linked) {
                    const ref = current.metadata.isRef === true;
                    const id = `rel-${ref ? 'ref' : 'contains'}-${op.targetFolderId}-${current.id}`;
                    relations.set(id, {
                      id,
                      sourceId: op.targetFolderId,
                      targetId: current.id,
                      kind: ref ? 'reference' : 'contains',
                      label: ref ? '引用' : null,
                    });
                    const original = current.metadata.refOf;
                    if (
                      typeof original === 'string' &&
                      original !== current.id &&
                      latest.items.get(original)?.sourcePath === op.sourcePath
                    ) {
                      refreshPatches.push({
                        id: original,
                        parentGroupId: op.targetFolderId,
                        sourcePath: res.newPath,
                      });
                    }
                  }
                }
                const oldDirNorm = parentDirOf(op.sourcePath);
                const newDirNorm = normalizeDirPath(op.targetDir);
                const foldersToRefresh = new Set<string>([op.targetFolderId]);
                if (op.oldFolderId) {
                  foldersToRefresh.add(op.oldFolderId);
                }
                for (const candidate of latest.items.values()) {
                  if (candidate.kind !== 'folder' || !candidate.sourcePath) {
                    continue;
                  }
                  const candNorm = normalizeDirPath(candidate.sourcePath);
                  if (candNorm === oldDirNorm || candNorm === newDirNorm) {
                    foldersToRefresh.add(candidate.id);
                  }
                }
                for (const folderId of foldersToRefresh) {
                  const folderItem = latest.items.get(folderId);
                  if (!folderItem) {
                    continue;
                  }
                  const prevRev =
                    typeof folderItem.metadata.scanRevision === 'number'
                      ? folderItem.metadata.scanRevision
                      : 0;
                  refreshPatches.push({
                    id: folderId,
                    metadata: {
                      ...folderItem.metadata,
                      scanRevision: prevRev + 1,
                    },
                  });
                }
                ctx.canvasState.commitGraph({
                  patches: refreshPatches,
                  ...(!isCopy ? { relations } : {}),
                });
                if (!isCopy)
                  syncDisk(ctx.canvasState, [{ from: op.sourcePath, to: res.newPath }], [], true);
                const detail = `已${verb}「${op.title}」至「${op.targetTitle}」${res.simulated ? '（网页模拟）' : ''}`;
                ctx.tasks.completeTask(moveTaskId, detail);
                ctx.ui.pushToast(detail, 'success', 2600);
              } else {
                ctx.tasks.failTask(moveTaskId, `${verb}未完成`);
              }
            })
            .catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              if (err instanceof DOMException && err.name === 'AbortError') return;
              ctx.tasks.failTask(moveTaskId, msg);
              ctx.ui.pushToast(`${verb}本地文件失败：${msg}`, 'error', 3400);
            });
        };
        if (moveOps.length > 0 && onRequestFolderTransfer) {
          onRequestFolderTransfer({
            paths: moveOps.map((op) => op.sourcePath),
            targetDir: moveOps[0]!.targetDir,
            execute: (chosenOp) => {
              for (const op of moveOps) {
                runMoveOp(op, chosenOp === 'copy');
              }
            },
          });
        } else {
          for (const op of moveOps) {
            runMoveOp(op, copy);
          }
        }
      } else {
        ctx.emit('intent:move-items', { moves });
      }
      ctx.emit('canvas:drag-positions', { positions: [] });
    },
    [
      clearGuides,
      clearPreview,
      finishDrag,
      commitNodes,
      containerRef,
      screenToFlowPosition,
      previewRef,
      ctx,
      nodesRef,
      activeDragIdsRef,
      dragSnapCacheRef,
      setDropTargetFolderId,
      onRequestFolderTransfer,
    ],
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

  return {
    clearGuides,
    handleNodesChange,
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop,
    handleConnect,
  };
}
