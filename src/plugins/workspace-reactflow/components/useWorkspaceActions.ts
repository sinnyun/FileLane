import {
  useCallback,
  useMemo,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation, IndexedEntrySummary, Point2D } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { createInsertedNoteItem } from '../logic/edgeMeta';
import {
  buildCloseSubFolderPlan,
  buildOpenSubFolderPlan,
  computeSubfolderTreeLayout,
} from '../logic/subfolderFlow';
import type { QuickPeekRequest, WorkspaceActions } from '../types/workspaceActions';
import { getNextLatticeStage, LATTICE_STAGE_TRACKS } from './nodes/helpers';
import {
  listDirectChildItems,
  type ChildDragGhostState,
  type LazyThumbStore,
} from './workspaceHelpers';

export interface UseWorkspaceActionsParams {
  ctx: Context;
  containerRef: RefObject<HTMLDivElement | null>;
  childDragCleanupRef: MutableRefObject<(() => void) | null>;
  lazyThumbStore: LazyThumbStore;
  dropTargetFolderId: string | null;
  focusedContainerId: string | null;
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
        let targetTrack: CanvasItem | undefined;
        for (const candidate of stateSnap.items.values()) {
          if (
            candidate.metadata.swimlane === true &&
            (candidate.metadata.swimlaneKey === nextStage || candidate.title === nextStage)
          ) {
            targetTrack = candidate;
            break;
          }
        }
        let nextPos = {
          x: source.position.x + source.size.width + 90,
          y: source.position.y,
        };
        let nextParentGroupId: string | null = null;
        const extraUpserts: CanvasItem[] = [];
        if (targetTrack) {
          let maxBottom = targetTrack.position.y + 52;
          for (const member of stateSnap.items.values()) {
            if (member.parentGroupId === targetTrack.id) {
              maxBottom = Math.max(maxBottom, member.position.y + member.size.height + 24);
            }
          }
          nextPos = { x: targetTrack.position.x + 16, y: maxBottom };
          nextParentGroupId = targetTrack.id;
          const neededHeight = nextPos.y + source.size.height + 20 - targetTrack.position.y;
          if (neededHeight > targetTrack.size.height) {
            extraUpserts.push({
              ...targetTrack,
              size: { width: targetTrack.size.width, height: neededHeight },
            });
          }
        }
        const nextItem: CanvasItem = {
          ...source,
          id: nextId,
          parentGroupId: nextParentGroupId,
          position: nextPos,
          zIndex: Math.max(1, source.zIndex + 1),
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
        ctx.canvasState.commitGraph({
          upserts: [...extraUpserts, nextItem],
          relations: nextRelations,
        });
        ctx.canvasState.setSelection([nextId], false);
        ctx.ui.pushToast(`已推进至「${nextStage}」并建立连线`, 'success', 2200);
      },
      addItemToTrack: (trackId, stage) => {
        const stateSnap = ctx.canvasState.getState();
        const track = stateSnap.items.get(trackId);
        const now = Date.now();
        const itemId = `track-item-${now}-${Math.floor(Math.random() * 1000)}`;
        const size = { width: 220, height: 112 };
        let pos = {
          x: 40 + Math.max(0, LATTICE_STAGE_TRACKS.indexOf(stage)) * 280,
          y: 68,
        };
        const upserts: CanvasItem[] = [];
        if (track) {
          let maxBottom = track.position.y + 52;
          for (const member of stateSnap.items.values()) {
            if (member.parentGroupId === track.id) {
              maxBottom = Math.max(maxBottom, member.position.y + member.size.height + 24);
            }
          }
          pos = { x: track.position.x + 16, y: maxBottom };
          const neededHeight = pos.y + size.height + 20 - track.position.y;
          if (neededHeight > track.size.height) {
            upserts.push({
              ...track,
              size: { width: track.size.width, height: neededHeight },
            });
          }
        }
        const item: CanvasItem = {
          id: itemId,
          kind: 'note',
          title: `新文件_${stage.slice(0, 2)}.md`,
          sourcePath: null,
          archiveSource: null,
          mimeType: 'text/markdown',
          position: pos,
          size,
          rotation: 0,
          zIndex: Math.max(1, stateSnap.items.size + 1),
          parentGroupId: track ? track.id : null,
          displayUrl: null,
          loadedLod: 'lod0',
          metadata: { manual: true, stage, content: '双击编辑内容…' },
        };
        upserts.push(item);
        ctx.canvasState.commitGraph({ upserts });
        ctx.canvasState.setSelection([itemId], false);
        ctx.ui.pushToast(`已新建到「${stage}」`, 'success', 1800);
      },
      toggleTrackColumns: (trackId) => {
        const stateSnap = ctx.canvasState.getState();
        const track = stateSnap.items.get(trackId);
        if (!track) {
          return;
        }
        const nextCols = track.metadata.trackColumns === 2 ? 1 : 2;
        ctx.canvasState.enqueuePatches([
          { id: trackId, metadata: { ...track.metadata, trackColumns: nextCols } },
        ]);
        ctx.canvasState.flush();
        ctx.emit('intent:apply-swimlanes', {
          orientation: 'vertical',
          laneOrder: [...LATTICE_STAGE_TRACKS],
          includeEmptyLanes: true,
          includeFolders: true,
        });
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
        const branchTaskId = ctx.tasks.startTask({
          category: 'copy',
          title: `复制分支 · ${source.title}`,
          total: 1,
          completed: 1,
        });
        ctx.tasks.completeTask(branchTaskId, `已生成「${branchItem.title}」`);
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
      startChildDrag: (sourceFolderId, childItem, event) => {
        if (event.button !== 0) {
          return;
        }
        event.stopPropagation();
        childDragCleanupRef.current?.();

        const startX = event.clientX;
        const startY = event.clientY;
        const sourceNodeEl = event.currentTarget.closest('.fl-rf-node');
        const sourceRect = sourceNodeEl?.getBoundingClientRect() ?? null;
        let dragging = false;
        let exitedFocus = false;

        const isInsideRect = (x: number, y: number, rect: DOMRect | null): boolean =>
          rect !== null && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

        const cleanup = () => {
          window.removeEventListener('pointermove', onMove, true);
          window.removeEventListener('pointerup', onUp, true);
          window.removeEventListener('pointercancel', onCancel, true);
          window.removeEventListener('keydown', onKeyDown, true);
          if (childDragCleanupRef.current === cleanup) {
            childDragCleanupRef.current = null;
          }
          setChildDragGhost(null);
        };

        const computeCanDrop = (x: number, y: number): boolean => {
          const wsRect = containerRef.current?.getBoundingClientRect() ?? null;
          if (wsRect && !isInsideRect(x, y, wsRect)) {
            return false;
          }
          return !isInsideRect(x, y, sourceRect);
        };

        const onMove = (moveEvent: PointerEvent) => {
          const dx = moveEvent.clientX - startX;
          const dy = moveEvent.clientY - startY;
          if (!dragging) {
            if (Math.hypot(dx, dy) < 6) {
              return;
            }
            dragging = true;
          }
          moveEvent.preventDefault();
          const canDrop = computeCanDrop(moveEvent.clientX, moveEvent.clientY);
          if (canDrop && !exitedFocus && focusedContainerId === sourceFolderId) {
            exitedFocus = true;
            setFocusedContainerId(null);
          }
          setChildDragGhost({
            title: childItem.title,
            kind: childItem.kind,
            displayUrl: childItem.displayUrl,
            x: moveEvent.clientX,
            y: moveEvent.clientY,
            canDrop,
          });
        };

        const onUp = (upEvent: PointerEvent) => {
          const wasDragging = dragging;
          const canDrop = wasDragging && computeCanDrop(upEvent.clientX, upEvent.clientY);
          cleanup();
          if (!canDrop) {
            return;
          }
          // Suppress the trailing synthetic click event on drop targets.
          const worldPos = screenToFlowPosition({ x: upEvent.clientX, y: upEvent.clientY });
          const isFolder = childItem.kind === 'folder' || childItem.kind === 'group';
          const dropSize = isFolder
            ? { width: 320, height: 210 }
            : { width: 176, height: childItem.kind === 'image' ? 124 : 78 };
          const dropPos = {
            x: Math.round(worldPos.x - dropSize.width / 2),
            y: Math.round(worldPos.y - dropSize.height / 2),
          };
          const stateSnap = ctx.canvasState.getState();
          const resolvedChild = stateSnap.items.get(childItem.id) ?? childItem;
          const sourceFolder = stateSnap.items.get(sourceFolderId);
          const now = Date.now();
          const refId = `ref-${now}-${Math.floor(Math.random() * 1000)}`;
          const refItem: CanvasItem = {
            ...resolvedChild,
            id: refId,
            parentGroupId: null,
            position: dropPos,
            size: dropSize,
            zIndex: (sourceFolder?.zIndex ?? 0) + 2,
            displayUrl:
              childItem.displayUrl ??
              resolvedChild.displayUrl ??
              lazyThumbStore.getUrl(resolvedChild.id, resolvedChild.sourcePath) ??
              null,
            loadedLod:
              childItem.displayUrl || lazyThumbStore.getUrl(resolvedChild.id, resolvedChild.sourcePath)
                ? childItem.displayUrl
                  ? childItem.loadedLod
                  : 'lod1'
                : resolvedChild.loadedLod,
            metadata: {
              ...resolvedChild.metadata,
              isRef: true,
              refOf: resolvedChild.id,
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
          ctx.canvasState.commitGraph({ upserts: [refItem], relations: nextRelations });
          ctx.canvasState.setSelection([refId], false);
          const refTaskId = ctx.tasks.startTask({
            category: 'copy',
            title: `拖出独立节点 · ${resolvedChild.title}`,
            total: 1,
            completed: 1,
          });
          ctx.tasks.completeTask(refTaskId, '已放置到画布（保留原文件）');
          ctx.ui.pushToast(`已将「${resolvedChild.title}」拖出为独立节点（保留原文件）`, 'success', 2200);
        };

        const onCancel = () => {
          cleanup();
        };

        const onKeyDown = (keyEvent: KeyboardEvent) => {
          if (keyEvent.key === 'Escape') {
            cleanup();
          }
        };

        childDragCleanupRef.current = cleanup;
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
        window.addEventListener('keydown', onKeyDown, true);
      },
      pinRefCard: (sourceFolderId, childItem, worldPos) => {
        const stateSnap = ctx.canvasState.getState();
        const sourceFolder = stateSnap.items.get(sourceFolderId);
        const now = Date.now();
        const isFolder = childItem.kind === 'folder' || childItem.kind === 'group';
        const refId = `ref-${now}-${Math.floor(Math.random() * 1000)}`;
        const position = worldPos ?? {
          x: (sourceFolder?.position.x ?? 120) + (sourceFolder?.size.width ?? 260) + 96,
          y: (sourceFolder?.position.y ?? 120) + 20,
        };
        const sharedUrl =
          childItem.displayUrl ??
          lazyThumbStore.getUrl(childItem.id, childItem.sourcePath) ??
          null;
        const refItem: CanvasItem = {
          ...childItem,
          id: refId,
          parentGroupId: null,
          position,
          size: isFolder
            ? { width: 320, height: 210 }
            : { width: 176, height: childItem.kind === 'image' ? 124 : 78 },
          zIndex: (sourceFolder?.zIndex ?? 0) + 2,
          displayUrl: sharedUrl,
          loadedLod: sharedUrl ? (childItem.displayUrl ? childItem.loadedLod : 'lod1') : childItem.loadedLod,
          metadata: {
            ...childItem.metadata,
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
        ctx.canvasState.commitGraph({ upserts: [refItem], relations: nextRelations });
        ctx.canvasState.setSelection([refId], false);
        const refTaskId = ctx.tasks.startTask({
          category: 'copy',
          title: `创建引用副本 · ${childItem.title}`,
          total: 1,
          completed: 1,
        });
        ctx.tasks.completeTask(refTaskId, '已钉到画布（保留原文件）');
        ctx.ui.pushToast(`已创建「${childItem.title}」独立引用卡（保留原文件）`, 'success', 2400);
      },
      getChildItems: (folderId) => listDirectChildItems(ctx.canvasState.getState().items, folderId),
      openSubFolderNode: (parentFolderId, subFolder) => {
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
      collapseSubFolderNode: (subFolderId) => {
        const stateSnap = ctx.canvasState.getState();
        const target = stateSnap.items.get(subFolderId);
        const plan = buildCloseSubFolderPlan(
          stateSnap.items,
          stateSnap.relations,
          subFolderId,
        );
        if (!plan) {
          return;
        }
        ctx.canvasState.commitGraph({
          ...(plan.patches.length > 0 ? { patches: plan.patches } : {}),
          ...(plan.deletes.length > 0 ? { deletes: plan.deletes } : {}),
          relations: plan.relations,
        });
        if (target) {
          ctx.ui.pushToast(`已收起「${target.title}」分支`, 'info', 1800);
        }
      },
      resizeItem: (itemId, position, size) => {
        const stateSnap = ctx.canvasState.getState();
        const existing = stateSnap.items.get(itemId);
        if (!existing) {
          return;
        }
        const isFolder = existing.kind === 'folder' || existing.kind === 'group';
        const minW = isFolder ? 160 : 36;
        const minH = isFolder ? 170 : 36;
        const nextPosition = {
          x: Math.round(position.x),
          y: Math.round(position.y),
        };
        const nextSize = {
          width: Math.max(minW, Math.round(size.width)),
          height: Math.max(minH, Math.round(size.height)),
        };
        const patches: Array<{ id: string } & Partial<CanvasItem>> = [
          { id: itemId, position: nextPosition, size: nextSize },
        ];
        if (isFolder) {
          const nextItems = new Map(stateSnap.items);
          nextItems.set(itemId, { ...existing, position: nextPosition, size: nextSize });
          const reflow = computeSubfolderTreeLayout(nextItems, stateSnap.relations, itemId);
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
              }
            }
          }
        }
        ctx.canvasState.commitGraph({ patches });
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
      listFolderChildren: async (parentPath, offset = 0, limit = 60) => {
        const clean = parentPath.replace(/[\\/]+$/, '');
        const folderLabel = clean.split(/[\\/]/).filter(Boolean).pop() || parentPath;
        const taskId = ctx.tasks.startTask({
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
          ctx.tasks.completeTask(
            taskId,
            `已加载 ${page.entries.length}/${page.totalCount} 项`,
          );
          return page;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          ctx.tasks.failTask(taskId, msg);
          throw err;
        }
      },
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
      subscribeLazyThumbs: (listener: () => void) => lazyThumbStore.subscribe(listener),
      getRelations: () => Array.from(ctx.canvasState.getState().relations.values()),
    }),
    [
      childDragCleanupRef,
      containerRef,
      ctx,
      dropTargetFolderId,
      fitView,
      focusedContainerId,
      handleExpandArchive,
      lazyThumbStore,
      screenToFlowPosition,
      setChildDragGhost,
      setFocusedContainerId,
      setLightboxItem,
      setQuickPeek,
      setSelectedEdgeId,
      setSideExpandFolderId,
    ],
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
    handleLoadDemo,
    handleQuickAdd,
    handleWorkspaceDragOver,
    handleWorkspaceDrop,
  };
}
