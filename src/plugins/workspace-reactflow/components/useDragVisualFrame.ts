import { useCallback, useEffect, useRef } from 'react';
import type { AssistGuide } from '@core/services/assist.service';
import type { Point2D } from '@shared/domain';
import type { UseCanvasDragSyncParams } from './useCanvasDragSync';
import { guidesEqual } from './workspaceHelpers';

type VisualFrame = {
  positions: Array<{ id: string; position: Point2D }>;
  guides: AssistGuide[];
  folderId: string | null;
  stageId: string | null;
};
type VisualParams = Pick<
  UseCanvasDragSyncParams,
  'ctx' | 'setGuides' | 'setDropTargetFolderId' | 'setHoveredSwimlaneStage'
>;

/** Coalesce transient UI updates at the renderer's frame rate. The drag model
 * and snap calculation still receive every native position; commits never
 * depend on queued visual effects. */
export function useDragVisualFrame({
  ctx,
  setGuides,
  setDropTargetFolderId,
  setHoveredSwimlaneStage,
}: VisualParams) {
  const pending = useRef<VisualFrame | null>(null);
  const scheduled = useRef<number | null>(null);
  const cancelFrame = useCallback(() => {
    if (scheduled.current !== null) cancelAnimationFrame(scheduled.current);
    scheduled.current = null;
    pending.current = null;
  }, []);
  useEffect(() => cancelFrame, [cancelFrame]);

  const clearGuides = useCallback(() => {
    cancelFrame();
    setGuides((prev) => (prev.length === 0 ? prev : []));
  }, [cancelFrame, setGuides]);

  const queueVisualFrame = useCallback(
    (next: VisualFrame) => {
      pending.current = next;
      if (scheduled.current !== null) return;
      scheduled.current = requestAnimationFrame(() => {
        scheduled.current = null;
        const latest = pending.current;
        pending.current = null;
        if (!latest) return;
        ctx.emit('canvas:drag-positions', { positions: latest.positions });
        setGuides((current) => (guidesEqual(current, latest.guides) ? current : latest.guides));
        setDropTargetFolderId((current) =>
          current === latest.folderId ? current : latest.folderId,
        );
        setHoveredSwimlaneStage?.((current) =>
          current === latest.stageId ? current : latest.stageId,
        );
      });
    },
    [ctx, setGuides, setDropTargetFolderId, setHoveredSwimlaneStage],
  );

  return { queueVisualFrame, clearGuides };
}
