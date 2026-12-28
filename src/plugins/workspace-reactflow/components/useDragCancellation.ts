import { useCallback, useEffect, useRef } from 'react';
import { NodeChangeset } from '@xyflow/react';
import type { CanvasFlowNode } from '../types';
import type { UseCanvasDragSyncParams } from './useCanvasDragSync';

type CancellationParams = Pick<
  UseCanvasDragSyncParams,
  | 'ctx'
  | 'nodesRef'
  | 'activeDragIdsRef'
  | 'dragSnapCacheRef'
  | 'commitNodes'
  | 'setDropTargetFolderId'
  | 'setHoveredSwimlaneStage'
> & { clearPreview: () => void; clearGuides: () => void };

/** React Flow owns the gesture; the committed graph is authoritative until its
 * genuine end. Cancelled gestures must discard the trailing native raw echo. */
export function useDragCancellation({
  ctx,
  nodesRef,
  activeDragIdsRef,
  dragSnapCacheRef,
  commitNodes,
  clearPreview,
  clearGuides,
  setDropTargetFolderId,
  setHoveredSwimlaneStage,
}: CancellationParams) {
  const cancelled = useRef(false);
  const suppressedIds = useRef(new Set<string>());
  const root = useRef<{ rootPath: string | null } | null>(null);

  const beginDrag = useCallback(() => {
    cancelled.current = false;
    suppressedIds.current.clear();
    root.current = { rootPath: ctx.canvasState.getState().rootPath };
  }, [ctx]);

  const finishDrag = useCallback(() => {
    const discard =
      cancelled.current ||
      (root.current !== null && root.current.rootPath !== ctx.canvasState.getState().rootPath);
    root.current = null;
    cancelled.current = false;
    suppressedIds.current.clear();
    return discard;
  }, [ctx]);

  const filterCancelledChanges = useCallback((changes: NodeChangeset<CanvasFlowNode>) => {
    if (suppressedIds.current.size === 0) return changes;
    const next = changes.toArray().filter((change) => {
      if (
        change.type !== 'position' ||
        change.dragging === undefined ||
        !suppressedIds.current.has(change.id)
      )
        return true;
      // The native trailing stop echo comes *before* onNodeDragStop. Stop
      // rejecting positions for this ID after it, but still discard the stop.
      if (change.dragging === false) suppressedIds.current.delete(change.id);
      return false;
    });
    return new NodeChangeset(next);
  }, []);

  const cancelDrag = useCallback(() => {
    const ids = activeDragIdsRef.current;
    if (ids.size === 0) return false;
    cancelled.current = true;
    suppressedIds.current = new Set(ids);
    activeDragIdsRef.current = new Set();
    dragSnapCacheRef.current = null;
    clearPreview();
    clearGuides();
    setDropTargetFolderId(null);
    setHoveredSwimlaneStage?.(null);
    const items = ctx.canvasState.getState().items;
    commitNodes(
      nodesRef.current.flatMap((node) => {
        if (!ids.has(node.id)) return [node];
        const item = items.get(node.id);
        return item ? [{ ...node, position: { ...item.position }, dragging: false }] : [];
      }),
    );
    ctx.emit('canvas:drag-positions', { positions: [] });
    return true;
  }, [
    activeDragIdsRef,
    dragSnapCacheRef,
    clearPreview,
    clearGuides,
    setDropTargetFolderId,
    setHoveredSwimlaneStage,
    ctx,
    commitNodes,
    nodesRef,
  ]);

  useEffect(() => {
    const cancel = () => {
      cancelDrag();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && cancelDrag()) event.preventDefault();
    };
    const unsubscribe = ctx.canvasState.subscribeNonViewport((next, previous) => {
      if (
        next.rootPath !== previous.rootPath ||
        (next.items !== previous.items &&
          Array.from(activeDragIdsRef.current).some((id) => {
            const item = next.items.get(id);
            const old = previous.items.get(id);
            return (
              !item ||
              item.metadata.locked === true ||
              (old !== undefined &&
                (item.position.x !== old.position.x || item.position.y !== old.position.y))
            );
          }))
      )
        cancel();
    });
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      unsubscribe();
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', onKeyDown, true);
      // Switching workspace/unmounting also releases AppShell's save guard;
      // never call a local React state setter during unmount.
      if (activeDragIdsRef.current.size > 0) {
        activeDragIdsRef.current = new Set();
        dragSnapCacheRef.current = null;
        clearPreview();
        ctx.emit('canvas:drag-positions', { positions: [] });
      }
    };
  }, [ctx, cancelDrag, activeDragIdsRef, dragSnapCacheRef, clearPreview]);

  return { beginDrag, finishDrag, filterCancelledChanges };
}
