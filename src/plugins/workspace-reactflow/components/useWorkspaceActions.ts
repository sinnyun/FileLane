import { collectionTarget, collectReferenceItems } from '@core/file-tools/collectionDrop';
import {
  useCallback,
  useMemo,
  useState,
  useRef,
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from 'react';
import { canDragToWindows, dragCanvasFiles, suppressDragClick, wantsWindowsDrag } from '@core/file-tools/nativeDrag';
import { isDiskEntry } from '@shared/diskEntry';
import { fileParent, pathKey, physicalFile } from '../logic/folderGrid';
import { childDropTile, gridDropTarget } from './gridDropTarget';
import { performGridTransfer, type GridTransferRequest } from './gridTransfer';
import { branchItem } from '@core/services/branchItem';
import { getFolderPane, useFolderPane } from './useFolderPane';
import { getFolderWorkbench, useFolderWorkbench } from './useFolderWorkbench';
import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation, IndexedEntrySummary, Point2D } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  DEFAULT_COLLISION_GAP,
  computeCollisionAvoidancePatches,
  getDirectorySizeForCount,
  isDirectoryAutoSized,
  planAutoSizeAction,
} from '../logic/directorySize';
import { createInsertedNoteItem } from '../logic/edgeMeta';
import {
  buildCloseSubFolderPlan,
  buildOpenSubFolderPlan,
  buildOpenSubfolderPathPlan,
  buildToggleFolderCapsulePlan,
  computeSubfolderTreeLayout,
} from '../logic/subfolderFlow';
import { getLineagePanelService, getProjectIntelligenceService } from '../logic/services';
import type { QuickPeekRequest, WorkspaceActions } from '../types/workspaceActions';
import { resolveFileSource } from '../logic/fileReference';
import {
  listDirectChildItems,
  type ChildDragGhostState,
  type LazyThumbStore,
} from './workspaceHelpers';

import { folderBrowserRequest, type FocusedFolderRequest } from '../logic/folderBrowserFocus';
import { openSystemQuickLook } from '@core/services/quickLook';

export interface UseWorkspaceActionsParams {
  ctx: Context;
  containerRef: RefObject<HTMLDivElement | null>;
  childDragCleanupRef: MutableRefObject<(() => void) | null>;
  lazyThumbStore: LazyThumbStore;
  dropTargetFolderId: string | null;
  focusedContainerId: string | null;
  focusedFolderBrowser?: FocusedFolderRequest | null;
  setFocusedFolderBrowser?: Dispatch<SetStateAction<FocusedFolderRequest | null>>;
  openBrowsePath?: (path:string)=>void;
  singleSelectedId?: string | null;
  handleExpandArchive: (itemId: string, archivePath: string) => void;
  fitView: (options?: {
    nodes?: Array<{ id: string }>;
    padding?: number;
    duration?: number;
  }) => Promise<boolean>;
  screenToFlowPosition: (position: Point2D) => Point2D;
  setSelectedEdgeId: Dispatch<SetStateAction<string | null>>;
  setQuickPeek: Dispatch<SetStateAction<QuickPeekRequest | null>>;
  setSideExpandFolderId: Dispatch<SetStateAction<string | null>>;
  setLightboxItem: Dispatch<SetStateAction<CanvasItem | null>>;
  setFocusedContainerId: Dispatch<SetStateAction<string | null>>;
  setChildDragGhost: Dispatch<SetStateAction<ChildDragGhostState | null>>;
}

export function useWorkspaceActions({
  ctx,
  containerRef,
  childDragCleanupRef,
  lazyThumbStore,
  dropTargetFolderId,
  focusedContainerId,
  focusedFolderBrowser,
  setFocusedFolderBrowser,
  openBrowsePath,
  singleSelectedId,
  handleExpandArchive,
  fitView,
  screenToFlowPosition,
  setSelectedEdgeId,
  setQuickPeek,
  setSideExpandFolderId,
  setLightboxItem,
  setFocusedContainerId,
  setChildDragGhost,
}: UseWorkspaceActionsParams) {
  const [gridTransfer,setGridTransfer]=useState<GridTransferRequest|null>(null);
  const busy=useRef(false);
  const finishGridTransfer=useCallback((op:'copy'|'move'|null)=>{
    setGridTransfer(null);
    if(!op||!gridTransfer||busy.current)return;
    busy.current=true;
    void performGridTransfer(ctx,gridTransfer,op).catch(e=>ctx.ui.pushToast(String(e),'warning')).finally(()=>{busy.current=false;});
  },[ctx,gridTransfer]);
  useEffect(()=>{if(!gridTransfer)return;const unsubscribe=ctx.on('canvas:items-removed',({ids})=>{
    if(ids.includes(gridTransfer.sourceId)||ids.includes(gridTransfer.targetId))setGridTransfer(null);
  });return()=>{unsubscribe();};},[ctx,gridTransfer]);
  const applyResizeItem = useCallback(
    (itemId: string, position: Point2D, size: { width: number; height: number }) => {
      if (getFolderWorkbench(ctx)?.getPane(itemId)) return;
      const stateSnap = ctx.canvasState.getState();
      const existing = stateSnap.items.get(itemId);
      if (!existing) {
        return;
      }
      const isFolder = existing.kind === 'folder' || existing.kind === 'group';
      const minW = isFolder ? 160 : 36;
      const minH = isFolder ? 100 : 36;
      const nextPosition = {
        x: Math.round(position.x),
        y: Math.round(position.y),
      };
      const nextSize = {
        width: Math.max(minW, Math.round(size.width)),
        height: Math.max(minH, Math.round(size.height)),
      };
      const nextMeta = isFolder
        ? { ...existing.metadata, sizePolicy: 'manual' as const }
        : existing.metadata;
      const patches: Array<{ id: string } & Partial<CanvasItem>> = [
        {
          id: itemId,
          position: nextPosition,
          size: nextSize,
          ...(isFolder ? { metadata: nextMeta } : {}),
        },
      ];
      if (isFolder) {
        const nextItems = new Map(stateSnap.items);
        nextItems.set(itemId, {
          ...existing,
          position: nextPosition,
          size: nextSize,
          metadata: nextMeta,
        });
        const reflow = computeSubfolderTreeLayout(nextItems, stateSnap.relations, itemId);
        const patchedIds = new Set<string>([itemId]);
        if (reflow.size > 1) {
          for (const [id, pos] of reflow) {
            if (id === itemId) {
              continue;
            }
            const cur = nextItems.get(id);
            if (
              cur &&
              (Math.round(cur.position.x) !== pos.x || Math.round(cur.position.y) !== pos.y)
            ) {
              patches.push({ id, position: pos });
              patchedIds.add(id);
              nextItems.set(id, { ...cur, position: pos });
            }
          }
        }
        // Minimum-displacement collision avoidance merged into the same undo step.
        const avoidance = computeCollisionAvoidancePatches(
          nextItems,
          itemId,
          nextPosition,
          nextSize,
          DEFAULT_COLLISION_GAP,
        );
        for (const patch of avoidance) {
          if (!patchedIds.has(patch.id) && ctx.canvasState.sharesLayoutGroup(existing, nextItems.get(patch.id)!)) {
            patches.push(patch);
          }
        }
      }
      ctx.canvasState.commitGraph({ patches });
    },
    [ctx],
  );

  const updateItemMetadata = useCallback<WorkspaceActions['updateItemMetadata']>(
    (itemId, patch) => {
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
    [ctx],
  );

  const pinRefCard = useCallback((sourceFolderId: string, childItem: CanvasItem, worldPos?: Point2D) => {
    const stateSnap = ctx.canvasState.getState();
    const sourceFolder = resolveFileSource(stateSnap.items, sourceFolderId, childItem, worldPos);
    if (!sourceFolder) return false;
    sourceFolderId = sourceFolder.id;
    const now = Date.now();
    const isFolder = childItem.kind === 'folder' || childItem.kind === 'group';
    const refId = `ref-${now}-${Math.floor(Math.random() * 1000)}`;
    const position = worldPos ?? {
      x: sourceFolder.position.x + sourceFolder.size.width + 96,
      y: sourceFolder.position.y + 20,
    };
    const sharedUrl =
      childItem.displayUrl ??
      lazyThumbStore.getUrl(childItem.id, childItem.sourcePath) ??
      null;
    const metadata = { ...childItem.metadata };
    delete metadata.virtualIntelNode;
    const size = isFolder
      ? { width: 320, height: 210 }
      : { width: 176, height: childItem.kind === 'image' ? 124 : 78 };
    const refItem: CanvasItem = {
      ...childItem,
      id: refId,
      parentGroupId: null,
      position,
      size,
      zIndex: sourceFolder.zIndex + 2,
      displayUrl: sharedUrl,
      loadedLod: sharedUrl ? (childItem.displayUrl ? childItem.loadedLod : 'lod1') : childItem.loadedLod,
      metadata: {
        ...metadata,
        isRef: true,
        refOf: childItem.id,
        refSourceFolder: sourceFolderId,
        ...(isFolder ? { collapsed: true } : {}),
      },
    };
    const nextRelations = new Map(stateSnap.relations);
    const relId = `rel-ref-${now}-${Math.floor(Math.random() * 1000)}`;
    nextRelations.set(relId, {
      id: relId,
      sourceId: sourceFolderId,
      targetId: refId,
      kind: 'reference',
      label: '引用',
    });
    ctx.canvasState.commitGraph({
      upserts: stateSnap.items.has(sourceFolderId) ? [refItem] : [sourceFolder, refItem],
      relations: nextRelations,
    });
    ctx.canvasState.setSelection([refId], false);
    const refTaskId = ctx.tasks.startTask({
      category: 'copy',
      title: `创建引用副本 · ${childItem.title}`,
      total: 1,
      completed: 1,
    });
    ctx.tasks.completeTask(refTaskId, '已钉到画布（保留原文件）');
    ctx.ui.pushToast(`已创建「${childItem.title}」独立引用卡（保留原文件）`, 'success', 2400);
    return true;
  }, [ctx, lazyThumbStore]);

  // Selection and drag state change baseActions; never tear down a filesystem
  // subscription merely because a node has become selected.
  const listFolderChildren = useCallback<WorkspaceActions['listFolderChildren']>(async (parentPath, offset = 0, limit = 60, options) => {
    const silent = options?.silent === true;
    const clean = parentPath.replace(/[\\/]+$/, '');
    const folderLabel = clean.split(/[\\/]/).filter(Boolean).pop() || parentPath;
    const taskId = silent
      ? null
      : ctx.tasks.startTask({
          category: 'folder',
          title: `加载文件夹 · ${folderLabel}`,
          detail: parentPath,
          total: 1,
          completed: 0,
        });
    try {
      const page = await ctx.bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
        parentPath,
        offset,
        limit,
      });
      if (taskId) {
        ctx.tasks.completeTask(
          taskId,
          `已加载 ${page.entries.length}/${page.totalCount} 项`,
        );
      }
      return page;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (taskId) {
        ctx.tasks.failTask(taskId, msg);
      }
      throw err;
    }
  }, [ctx]);
  const folderPane = useFolderPane(ctx);
  const folderWorkbench = useFolderWorkbench(ctx);
  const baseActions = useMemo<WorkspaceActions>(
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
        const service=getFolderWorkbench(ctx);
        const normal=ids.filter(id=>!service?.getPane(id));
        for(const id of ids) if(service?.getPane(id))service.remove(id);
        if(normal.length)ctx.emit('intent:remove-items', { ids:normal });
      },
      expandArchive: handleExpandArchive,
      toggleCollapse: (itemId) => {
        ctx.emit('intent:toggle-folder-collapse', { itemId });
      },
      updateItemMetadata,
      toggleLock: (ids) => {
        if (ids.length === 0) {
          return;
        }
        const items = ctx.canvasState.getState().items;
        const targets = ids
          .map((id) => items.get(id))
          .filter((item): item is CanvasItem => Boolean(item));
        if (targets.length === 0) {
          return;
        }
        const shouldUnlock = targets.every((item) => item.metadata.locked === true);
        const upserts = targets.map((item) => {
          const nextMeta = { ...item.metadata };
          if (shouldUnlock) {
            delete nextMeta.locked;
          } else {
            nextMeta.locked = true;
          }
          return { ...item, metadata: nextMeta };
        });
        ctx.canvasState.commitGraph({ upserts });
        if (targets.length === 1) {
          ctx.ui.pushToast(
            shouldUnlock
              ? `已解锁「${targets[0]!.title}」`
              : `已锁定「${targets[0]!.title}」`,
            'info',
            1800,
          );
        } else {
          ctx.ui.pushToast(
            shouldUnlock ? `已解锁 ${targets.length} 个节点` : `已锁定 ${targets.length} 个节点`,
            'info',
            1800,
          );
        }
      },
      branchItem: (itemId) => { branchItem(ctx, itemId); },
      focusContainer: (itemId) => {
        const item=ctx.canvasState.getState().items.get(itemId);
        if(!item)return;
        if(item.kind==='folder'){
          const request=folderBrowserRequest(item,ctx.canvasState.getDocumentEpoch());
          if(!request){ctx.ui.pushToast('此文件夹没有可浏览的真实目录路径','warning');return;}
          setQuickPeek(null);setSideExpandFolderId(null);
          setFocusedFolderBrowser?.(current=>current?.itemId===request.itemId&&current.path===request.path&&current.epoch===request.epoch?current:request);
          return;
        }
        setFocusedFolderBrowser?.(null);
        setFocusedContainerId(itemId);
        setQuickPeek(null);
        void fitView({ nodes: [{ id: itemId }], padding: 0.35, duration: 220 });
      },
      exitFocus: () => {
        if(focusedFolderBrowser){setFocusedFolderBrowser?.(null);return;}
        setFocusedContainerId(null);
        void fitView({ padding: 0.2, duration: 220 });
      },
      focusedContainerId,
      focusedFolderId: focusedFolderBrowser?.itemId??null,
      canFocusFolderBrowser: itemId=>{
        const live=ctx.canvasState.getState();
        return Boolean(setFocusedFolderBrowser&&singleSelectedId===itemId&&live.selection.size===1&&
          live.selection.has(itemId)&&folderBrowserRequest(live.items.get(itemId),ctx.canvasState.getDocumentEpoch()));
      },
      canOpenFolderInBrowser: itemId=>Boolean(openBrowsePath&&singleSelectedId===itemId&&
        folderBrowserRequest(ctx.canvasState.getState().items.get(itemId),ctx.canvasState.getDocumentEpoch())),
      openFolderInBrowser: itemId=>{
        const live=ctx.canvasState.getState();
        if(live.selection.size!==1||!live.selection.has(itemId))return;
        const request=folderBrowserRequest(live.items.get(itemId),ctx.canvasState.getDocumentEpoch());
        if(request&&openBrowsePath)openBrowsePath(request.path);
      },
      dropTargetFolderId,
      quickLookOriginalFile: item=>{
        if(physicalFile(item)&&item.sourcePath)void openSystemQuickLook(ctx,item.sourcePath);
      },
      openQuickPeek: (request) => {
        setQuickPeek(request);
      },
      toggleSideExpand: (folderId) => {
        setSideExpandFolderId(folderId);
        setQuickPeek({itemId:folderId,mode:'folder',anchorX:240,anchorY:160});
      },
      openLightbox: (item) => {
        setLightboxItem(item);
      },
      getGridProject:()=>ctx.canvasState.getDocumentEpoch(),
      getCanvasRootPath:()=>ctx.canvasState.getState().rootPath,
      openFolderMenu:(ownerId,path,items,event)=>{
        event.preventDefault();
        event.stopPropagation();
        ctx.ui.openContextMenu({
          x:event.clientX,y:event.clientY,screenX:event.screenX,screenY:event.screenY,shiftKey:event.shiftKey,
          targetKind:'node',targetIds:[],
          folderTarget:{
            ownerId,path,items,epoch:ctx.canvasState.getDocumentEpoch(),
            actions:items.length===1?[{
              id:'folder-pin-ref',label:'在画布上创建引用',
              onSelect:()=>{pinRefCard(ownerId,items[0]!);},
            }]:[],
          },
        });
      },
      accessOriginalFile:(sourceFolderId,child,op)=>{
        const folder=ctx.canvasState.getState().items.get(sourceFolderId),pane=getFolderWorkbench(ctx)?.getPane(sourceFolderId);
        if(!ctx.bridge.isTauri()||!physicalFile(child)||!child.sourcePath||!folder?.sourcePath||!pane||pane.pathStatus||fileParent(child.sourcePath)!==pathKey(folder.sourcePath))return;
        const path=child.sourcePath;
        const result=op==='open'?ctx.bridge.invoke(IPC_COMMANDS.FS_OPEN_ENTRY,{path}).then(res=>res.opened):
          ctx.bridge.invoke(IPC_COMMANDS.FS_REVEAL_ENTRY,{path}).then(res=>res.revealed);
        void result.then(ok=>{if(!ok)ctx.ui.pushToast('系统未能打开该文件或位置','warning');}).catch(e=>ctx.ui.pushToast(String(e),'warning'));
      },
      exportOriginalFile: !canDragToWindows(ctx.bridge) ? undefined : (sourceFolderId, children) => {
        const folder = ctx.canvasState.getState().items.get(sourceFolderId);
        if (!folder?.sourcePath) return;
        const parent = pathKey(folder.sourcePath);
        if (children.some(child => !isDiskEntry(child) || fileParent(child.sourcePath) !== parent)) {
          ctx.ui.pushToast('文件已不在当前目录，请刷新后重试', 'warning');
          return;
        }
        dragCanvasFiles(ctx, children);
      },
      startChildDrag: (sourceFolderId, childItem, event, onPlaced, grid) => {
        if (event.button !== 0) {
          return;
        }
        event.stopPropagation();
        childDragCleanupRef.current?.();

        const startX = event.clientX;
        const startY = event.clientY;
        const sourceNodeEl = event.currentTarget.closest('.fl-rf-node, [data-canvas-drag-source]');
        const sourceEl = event.currentTarget;
        const sourceRect = sourceNodeEl?.getBoundingClientRect() ?? null;
        const native = canDragToWindows(ctx.bridge) && isDiskEntry(childItem) && event.pointerType !== 'touch';
        const epoch = ctx.canvasState.getDocumentEpoch();
        let dragging = false;
        let exitedFocus = false;
        let hoveredPaneEl: HTMLElement | null = null;
        let hoveredGrid:HTMLElement|null=null;
        const updateHoverGrid=(node?:HTMLElement)=>{if(hoveredGrid===node)return;if(hoveredGrid)delete hoveredGrid.dataset.gridDrop;
          hoveredGrid=node??null;if(hoveredGrid)hoveredGrid.dataset.gridDrop='true';};
        const gridTarget=(e:PointerEvent)=>grid?gridDropTarget(ctx,containerRef.current,
          document.elementFromPoint?.(e.clientX,e.clientY)??null,sourceFolderId,grid):null;

        const clearPaneHover = () => {
          if (hoveredPaneEl) {
            delete hoveredPaneEl.dataset.paneDragOver;
            hoveredPaneEl = null;
          }
        };

        const isInsideRect = (x: number, y: number, rect: DOMRect | null): boolean =>
          rect !== null && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

        const cleanup = () => {
          if (sourceEl.hasPointerCapture?.(event.pointerId)) sourceEl.releasePointerCapture(event.pointerId);
          clearPaneHover();updateHoverGrid();
          getFolderWorkbench(ctx)?.cancelDrag();
          window.removeEventListener('pointermove', onMove, true);
          window.removeEventListener('pointerup', onUp, true);
          window.removeEventListener('pointercancel', onCancel, true);
          window.removeEventListener('blur', cleanup);
          window.removeEventListener('keydown', onKeyDown, true);
          if (childDragCleanupRef.current === cleanup) {
            childDragCleanupRef.current = null;
          }
          setChildDragGhost(null);
        };

        const paneTarget = (e: PointerEvent) => {
          if(childItem.kind==='folder')return null;
          const hit=document.elementFromPoint?.(e.clientX,e.clientY)??null;
          // An explicit directory card wins even when dragging out of the focus area.
          // The rest of the main grid still accepts "remove from focus" without disk I/O.
          if(grid && childDropTile(hit))return null;
          return getFolderPane(ctx)?.dropTarget(sourceEl,hit,sourceFolderId,childItem)??null;
        };

        const materialTarget = (e:PointerEvent) =>
          document.elementFromPoint?.(e.clientX,e.clientY)?.closest<HTMLElement>('[data-material-chip]')?.dataset.materialChip;
        const computeCanDrop = (x: number, y: number): boolean => {
          const wsRect = containerRef.current?.getBoundingClientRect() ?? null;
          if (!wsRect || !isInsideRect(x, y, wsRect)) {
            return false;
          }
          return !isInsideRect(x, y, sourceRect);
        };

        const onMove = (moveEvent: PointerEvent) => {
          if (moveEvent.pointerId !== event.pointerId) return;
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;
          if (!dragging) {
            if (Math.hypot(dx, dy) < 6) {
              return;
            }
            dragging = true;
            if (native && sourceEl.isConnected) sourceEl.setPointerCapture?.(event.pointerId);
          }
          moveEvent.preventDefault();
          if (native && wantsWindowsDrag(moveEvent)) {
            cleanup();
            suppressDragClick();
            if (ctx.canvasState.getDocumentEpoch() === epoch && (!grid || grid.isCurrent())) {
              dragCanvasFiles(ctx, grid?.items ?? [childItem]);
            }
            return;
          }
          const target = paneTarget(moveEvent);
          const collecting = collectionTarget(document.elementFromPoint?.(moveEvent.clientX,moveEvent.clientY));
          const world=screenToFlowPosition({x:moveEvent.clientX,y:moveEvent.clientY});
          const wb=getFolderWorkbench(ctx);
          const withinCanvas=isInsideRect(moveEvent.clientX,moveEvent.clientY,containerRef.current?.getBoundingClientRect()??null);
          const workbenchRegion=withinCanvas&&childItem.kind==='folder' && Boolean(wb?.isDropRegion(world));
          const workbenchTarget=withinCanvas&&childItem.kind==='folder' && Boolean(wb?.previewDrag(childItem,world));
          if(!withinCanvas)wb?.cancelDrag();
          const panelEl = target?.element;
          if (target?.allowed && panelEl) {
            if (hoveredPaneEl !== panelEl) {
              clearPaneHover();
              hoveredPaneEl = panelEl;
              hoveredPaneEl.dataset.paneDragOver = 'true';
            }
          } else {
            clearPaneHover();
          }
          const g=target||workbenchRegion||materialTarget(moveEvent)?null:gridTarget(moveEvent);
          updateHoverGrid(g?.kind==='transfer'?g.element:undefined);
          const canDrop = target?.allowed ?? (g?g.kind!=='blocked':workbenchRegion?workbenchTarget:computeCanDrop(moveEvent.clientX, moveEvent.clientY));
          if (!target && !workbenchTarget && canDrop && !exitedFocus && focusedContainerId === sourceFolderId) {
            exitedFocus = true;
            setFocusedContainerId(null);
          }
          setChildDragGhost({
            title: grid&&grid.items.length>1?'已选 '+grid.items.length+' 个文件':childItem.title,
            kind: childItem.kind,
            displayUrl: childItem.displayUrl,
            x: moveEvent.clientX,
            y: moveEvent.clientY,
            materialTarget:materialTarget(moveEvent),
            paneHint: collecting ? (collecting.kind==='shelf'?'松开加入收集篮（引用）':'松开复制到全局档案') : target?.hint ?? g?.hint ?? (workbenchRegion?(workbenchTarget?'松开加入主容器':'此落点不可分割'):undefined),
            canDrop: !!collecting || canDrop,
          });
        };

        const onUp = (upEvent: PointerEvent) => {
          if (upEvent.pointerId !== event.pointerId) return;
          if (dragging) {
            const suppress = (click: MouseEvent) => {
              if (!click.detail || click.clientX !== upEvent.clientX || click.clientY !== upEvent.clientY) return;
              click.stopPropagation();
              click.preventDefault();
            };
            window.addEventListener('click', suppress, { capture: true, once: true });
            window.setTimeout(() => window.removeEventListener('click', suppress, true), 0);
          }
          if(dragging&&grid&&!grid.isCurrent()){cleanup();return;}
          const archiveTarget = dragging && collectionTarget(document.elementFromPoint?.(upEvent.clientX, upEvent.clientY));
          if (archiveTarget) {
            cleanup();
            if (epoch !== ctx.canvasState.getDocumentEpoch()) return;
            const entries = grid?.items ?? [childItem];
            if(entries.every(isDiskEntry)) collectReferenceItems(ctx,archiveTarget,entries.map(item=>({path:item.sourcePath,name:item.title,isDir:item.kind==='folder'})),'project');
            else ctx.ui.pushToast('只能收录真实的项目文件或文件夹','warning');
            return;
          }
          const material = dragging && materialTarget(upEvent);
          if(material){
            cleanup();
            for(const entry of grid?.items??[childItem])if(entry.sourcePath&&!entry.archiveSource)void getProjectIntelligenceService(ctx)?.appendMaterial?.(entry.sourcePath,material);
            return;
          }
          const target = dragging ? paneTarget(upEvent) : null;
          if (target) {
            cleanup();
            const folder = ctx.canvasState.getState().items.get(sourceFolderId);
            if (target.allowed && folder) {
              for(const entry of grid?.items??[childItem]){const latest=ctx.canvasState.getState().items.get(sourceFolderId);
                if(latest&&entry.kind!=='folder'&&entry.kind!=='group')getFolderPane(ctx)?.drop(latest,entry,{resizeItem:applyResizeItem,updateItemMetadata},target.action);}
            }
            return;
          }
          const wb=getFolderWorkbench(ctx);
          const point=screenToFlowPosition({x:upEvent.clientX,y:upEvent.clientY});
          if(dragging&&childItem.kind==='folder'&&isInsideRect(upEvent.clientX,upEvent.clientY,containerRef.current?.getBoundingClientRect()??null)&&wb?.isDropRegion(point)){
            const accepted=wb.dropDrag(childItem,point);
            cleanup();if(accepted)onPlaced?.();return;
          }
          if(dragging&&grid){
            const g=gridTarget(upEvent);
            if(g){
              cleanup();
              if(g.kind==='reorder')grid.reorder(g.key);
              else if(g.kind==='transfer'){if(busy.current)ctx.ui.pushToast('请等待当前传输结束','info');else setGridTransfer(g.request);}
              else if(g.notify)ctx.ui.pushToast(g.hint,'warning');
              return;
            }
          }
          const wasDragging = dragging;
          const canDrop = wasDragging && computeCanDrop(upEvent.clientX, upEvent.clientY);
          cleanup();
          if (!canDrop) {
            return;
          }
          const worldPos = screenToFlowPosition({ x: upEvent.clientX, y: upEvent.clientY });
          const isFolder = childItem.kind === 'folder' || childItem.kind === 'group';
          const dropSize = isFolder
            ? { width: 320, height: 210 }
            : { width: 176, height: childItem.kind === 'image' ? 124 : 78 };
          const dropPos = {
            x: Math.round(worldPos.x - dropSize.width / 2),
            y: Math.round(worldPos.y - dropSize.height / 2),
          };
          const batch=grid?.items??[childItem], cols=Math.max(1,Math.ceil(Math.sqrt(batch.length)));
          let placed=false;
          batch.forEach((entry,i)=>{if(pinRefCard(sourceFolderId,entry,{x:dropPos.x+(i%cols)*208,y:dropPos.y+Math.floor(i/cols)*150}))placed=true;});
          if(placed)onPlaced?.();
        };

        const onCancel = (cancel: PointerEvent) => {
          if (cancel.pointerId === event.pointerId) cleanup();
        };

        const onKeyDown = (keyEvent: KeyboardEvent) => {
          if (keyEvent.key === 'Escape') {
            if (dragging) keyEvent.stopPropagation();
            cleanup();
          }
        };

        childDragCleanupRef.current = cleanup;
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
        window.addEventListener('blur', cleanup);
        window.addEventListener('keydown', onKeyDown, true);
      },
      pinRefCard,
      getChildItems: (folderId) => listDirectChildItems(ctx.canvasState.getState().items, folderId),
      openSubFolderNode: (parentFolderId, subFolder) => {
        if(getFolderWorkbench(ctx)?.openChild(parentFolderId,subFolder))return;
        const stateSnap = ctx.canvasState.getState();
        const plan = buildOpenSubFolderPlan(
          stateSnap.items,
          stateSnap.relations,
          parentFolderId,
          subFolder,
        );
        if (!plan) {
          return;
        }
        if (plan.alreadyExpanded) {
          if (stateSnap.items.get(plan.targetId)?.metadata.folderCapsule === true) {
            ctx.canvasState.commitGraph({
              patches: buildToggleFolderCapsulePlan(stateSnap.items, stateSnap.relations, plan.targetId),
            });
          }
          ctx.canvasState.setSelection([plan.targetId], false);
          void fitView({ nodes: [{ id: plan.targetId }], padding: 0.35, duration: 220 });
          return;
        }
        ctx.canvasState.commitGraph({
          ...(plan.upserts.length > 0 ? { upserts: plan.upserts } : {}),
          ...(plan.patches.length > 0 ? { patches: plan.patches } : {}),
          relations: plan.relations,
        });
        ctx.canvasState.setSelection([plan.targetId], false);
        ctx.ui.pushToast(`已在右侧展开「${subFolder.title}」并自动避让排列`, 'success', 2000);
      },
      openSubFolderPath: (path) => {
        const state = ctx.canvasState.getState();
        const plan = buildOpenSubfolderPathPlan(state.items, state.relations, path);
        if (!plan) return;
        if (!plan.alreadyExpanded) {
          ctx.canvasState.commitGraph({
            upserts: plan.upserts,
            patches: plan.patches,
            relations: plan.relations,
          });
        }
        ctx.canvasState.setSelection([plan.targetId], false);
        const currentItems = ctx.canvasState.getState().items;
        const pathIds: string[] = [];
        const seen = new Set<string>();
        let id: string | undefined = plan.targetId;
        while (id && !seen.has(id)) {
          seen.add(id);
          pathIds.push(id);
          if (id === path[0]?.id) break;
          const origin: unknown = currentItems.get(id)?.metadata.expandedFromFolderId;
          id = typeof origin === 'string' ? origin : undefined;
        }
        // Let React Flow adopt the newly created nodes before fitting the viewport.
        requestAnimationFrame(() => {
          void fitView({ nodes: pathIds.map((pathId) => ({ id: pathId })), padding: 0.25, duration: 220 });
        });
      },
      collapseSubFolderNode: (subFolderId) => {
        const stateSnap = ctx.canvasState.getState();
        const target = stateSnap.items.get(subFolderId);
        const wb=getFolderWorkbench(ctx);
        if(wb?.getPane(subFolderId)){wb.remove(subFolderId);return;}
        const protectedIds=new Set([...(wb?.managedIds()??[]),...(wb?.hiddenIds()??[])]);
        const plan = buildCloseSubFolderPlan(
          stateSnap.items,
          stateSnap.relations,
          subFolderId,
          {protectedIds},
        );
        if (!plan) {
          return;
        }
        if(plan.patches.length||plan.deletes.length)ctx.canvasState.commitGraph({
          ...(plan.patches.length > 0 ? { patches: plan.patches } : {}),
          ...(plan.deletes.length > 0 ? { deletes: plan.deletes } : {}),
          relations: plan.relations,
        });
        if(plan.preserved?.length){ctx.ui.pushToast('该分支包含主容器引用，已保留相关路径和连线','info',2400);return;}
        if (target) {
          ctx.ui.pushToast(`已收起「${target.title}」分支`, 'info', 1800);
        }
      },
      toggleFolderCapsule: (itemId) => {
        if(getFolderWorkbench(ctx)?.getPane(itemId))return;
        const state = ctx.canvasState.getState();
        if (state.items.get(itemId)?.metadata.locked === true) {
          return;
        }
        const patches = buildToggleFolderCapsulePlan(state.items, state.relations, itemId);
        if (patches.length > 0) {
          ctx.canvasState.commitGraph({ patches });
        }
      },
      resizeItem: applyResizeItem,
      fitFolderToContent: (itemId, itemCount) => {
        if(getFolderWorkbench(ctx)?.getPane(itemId))return;
        const stateSnap = ctx.canvasState.getState();
        const existing = stateSnap.items.get(itemId);
        if (!existing || (existing.kind !== 'folder' && existing.kind !== 'group')) {
          return;
        }
        const targetSize = getDirectorySizeForCount(itemCount);
        const nextMeta = { ...existing.metadata, sizePolicy: 'auto' as const };
        const nextItems = new Map(stateSnap.items);
        nextItems.set(itemId, { ...existing, size: targetSize, metadata: nextMeta });
        const patches: Array<{ id: string } & Partial<CanvasItem>> = [
          { id: itemId, size: targetSize, metadata: nextMeta },
        ];
        const patchedIds = new Set<string>([itemId]);
        const reflow = computeSubfolderTreeLayout(nextItems, stateSnap.relations, itemId);
        if (reflow.size > 1) {
          for (const [id, pos] of reflow) {
            if (id === itemId) {
              continue;
            }
            const cur = nextItems.get(id);
            if (cur && (Math.round(cur.position.x) !== pos.x || Math.round(cur.position.y) !== pos.y)) {
              patches.push({ id, position: pos });
              patchedIds.add(id);
              nextItems.set(id, { ...cur, position: pos });
            }
          }
        }
        const avoidance = computeCollisionAvoidancePatches(
          nextItems,
          itemId,
          existing.position,
          targetSize,
          DEFAULT_COLLISION_GAP,
        );
        for (const patch of avoidance) {
          if (!patchedIds.has(patch.id) && ctx.canvasState.sharesLayoutGroup(existing, nextItems.get(patch.id)!)) {
            patches.push(patch);
          }
        }
        ctx.canvasState.commitGraph({ patches });
        ctx.ui.pushToast(
          `已适应内容大小：${targetSize.width}×${targetSize.height}（${itemCount} 项，自动档）`,
          'info',
          1800,
        );
      },
      applyFolderAutoSize: (itemId, itemCount) => {
        if(getFolderWorkbench(ctx)?.getPane(itemId))return;
        const stateSnap = ctx.canvasState.getState();
        const existing = stateSnap.items.get(itemId);
        if (!existing || existing.metadata.folderCapsule === true || !isDirectoryAutoSized(existing.metadata)) {
          return;
        }
        const targetSize = getDirectorySizeForCount(itemCount);
        const action = planAutoSizeAction(existing.size, targetSize);
        if (action === 'noop') {
          return;
        }
        const avoidance = computeCollisionAvoidancePatches(
          stateSnap.items,
          itemId,
          existing.position,
          targetSize,
          DEFAULT_COLLISION_GAP,
        );
        ctx.canvasState.enqueueTransientPatches([
          { id: itemId, size: targetSize },
          ...avoidance.filter(({ id }) =>
            ctx.canvasState.sharesLayoutGroup(existing, stateSnap.items.get(id)!),
          ),
        ]);
        ctx.canvasState.flush();
      },
      fitItemSize: (itemId, size) => {
        const existing = ctx.canvasState.getState().items.get(itemId);
        if (!existing) {
          return;
        }
        const nextWidth = Math.max(36, Math.round(size.width));
        const nextHeight = Math.max(36, Math.round(size.height));
        if (existing.size.width === nextWidth && existing.size.height === nextHeight) {
          return;
        }
        ctx.canvasState.enqueueTransientPatches([
          { id: itemId, size: { width: nextWidth, height: nextHeight } },
        ]);
        ctx.canvasState.flush();
      },
      listFolderChildren,
      subscribeFsChanges: (listener) => ctx.on('fs:items-changed', listener),
      requestFolderThumbnails: (entries: readonly IndexedEntrySummary[], label?: string) => {
        const tasks = lazyThumbStore.filterUnrequested(entries);
        if (tasks.length === 0) {
          return;
        }
        const thumbTaskId = ctx.tasks.registerThumbnailBatch(
          tasks.map((t) => t.id),
          label || '文件夹预览',
        );
        // Do NOT pass an explicit generation: background folder preview batches
        // must never cancel each other or starve viewport priority requests.
        void ctx.bridge
          .invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, {
            items: tasks,
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            lazyThumbStore.releaseRequested(tasks.map((t) => t.id));
            ctx.tasks.failTask(thumbTaskId, msg);
          });
      },
      getLazyThumbMap: () => lazyThumbStore.getMap(),
      getLazyThumbUrl: (id, sourcePath) => lazyThumbStore.getUrl(id, sourcePath),
      subscribeLazyThumbs: (listener: () => void) => lazyThumbStore.subscribe(listener),
      getRelations: () => Array.from(ctx.canvasState.getState().relations.values()),
      subscribeIntelligence: (listener: () => void) =>
        getProjectIntelligenceService(ctx)?.subscribe(listener) ?? (() => {}),
      getIntelligenceRevision: () => getProjectIntelligenceService(ctx)?.getRevision() ?? 0,
      getIntelligenceRootPath: () =>
        getProjectIntelligenceService(ctx)?.getSnapshot()?.rootPath ?? null,
      getFolderIntelligenceView: (folderAbsPath) =>
        getProjectIntelligenceService(ctx)?.getFolderView(folderAbsPath) ?? null,
      getFileStatus: (path) => getProjectIntelligenceService(ctx)?.getFileStatus(path) ?? null,
      isFoldGroupExpanded: (key) =>
        getProjectIntelligenceService(ctx)?.isFoldGroupExpanded(key) ?? false,
      toggleFoldGroup: (key) => {
        getProjectIntelligenceService(ctx)?.toggleFoldGroup(key);
      },
      openFolderRuleModal: (folderAbsPath, title) => {
        getProjectIntelligenceService(ctx)?.openRuleModal(folderAbsPath, title);
      },
      openVersionPeek: (primaryRelPath, memberRelPaths, title, anchorX, anchorY, sourceId) => {
        getProjectIntelligenceService(ctx)?.openVersionPeek({
          sourceId,
          primaryRelPath,
          memberRelPaths,
          title,
          anchorX,
          anchorY,
        });
      },
      inspectFileInLineage: (absPath, openPanel = false) => {
        getProjectIntelligenceService(ctx)?.inspectFile(absPath);
        if (openPanel) {
          getLineagePanelService(ctx)?.setOpen(true);
        }
      },
      openLineagePanel: (folder) => {
        const panel = getLineagePanelService(ctx);
        if(folder !== undefined && panel?.showPairs) panel.showPairs(folder);
        else panel?.setOpen(true);
      },
    }),
    [
      applyResizeItem,
      listFolderChildren,
      pinRefCard,
      childDragCleanupRef,
      containerRef,
      ctx,
      dropTargetFolderId,
      fitView,
      focusedContainerId,
      focusedFolderBrowser,
      setFocusedFolderBrowser,
      openBrowsePath,
      singleSelectedId,
      handleExpandArchive,
      lazyThumbStore,
      screenToFlowPosition,
      setChildDragGhost,
      setFocusedContainerId,
      setLightboxItem,
      setQuickPeek,
      setSelectedEdgeId,
      setSideExpandFolderId,
      updateItemMetadata,
    ],
  );

  // Only the optional contribution changes when it is toggled; existing IO callbacks stay stable.
  const actions = useMemo(() => ({ ...baseActions, folderPane, folderWorkbench,
    startWorkbenchDrag: folderWorkbench ? (item:CanvasItem,event:React.PointerEvent<HTMLElement>)=>
      folderWorkbench.startHeaderDrag(item,event,(point)=>{
        const b=containerRef.current?.getBoundingClientRect();
        return b&&point.x>=b.left&&point.x<=b.right&&point.y>=b.top&&point.y<=b.bottom?
          screenToFlowPosition(point):{x:NaN,y:NaN};
      }) : undefined,
  }), [baseActions, folderPane, folderWorkbench, screenToFlowPosition, containerRef]);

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
      let payload: {
        childId: string;
        sourceFolderId: string;
        createRef?: boolean;
        childItem?: CanvasItem;
      };
      try {
        payload = JSON.parse(raw) as {
          childId: string;
          sourceFolderId: string;
          createRef?: boolean;
          childItem?: CanvasItem;
        };
      } catch {
        return;
      }
      const fresh = ctx.canvasState.getState();
      const child = fresh.items.get(payload.childId) ?? payload.childItem;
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
    [actions, ctx, focusedContainerId, screenToFlowPosition, setFocusedContainerId],
  );

  return {
    actions,
    gridTransfer,
    finishGridTransfer,
    handleLoadDemo,
    handleQuickAdd,
    handleWorkspaceDragOver,
    handleWorkspaceDrop,
  };
}
