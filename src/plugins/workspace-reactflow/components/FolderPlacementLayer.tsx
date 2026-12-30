import { FolderPlusIcon } from '@shared/icons';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type PointerEvent } from 'react';
import type { Context } from 'cordis';
import type { CanvasItem, Point2D } from '@shared/domain';
import { createFolderReferenceItem } from '@core/shell/folderReference';
import {
  getFolderPlacementService,
  type FolderPlacementTarget,
} from '@core/services/folderPlacement.service';
import { getFolderWorkbench, useFolderWorkbench } from './useFolderWorkbench';

const FOLDER_PLACEMENT_SIZE = { width: 320, height: 210 } as const;

/**
 * Screen-space placement surface for the canvas tree quick-add flow.
 * - Moving over the main workbench reuses its existing previewDrag/dropDrag.
 * - Clicking elsewhere on the canvas adds a folder node centered at the pointer.
 */
export function FolderPlacementLayer({
  ctx,
  screenToFlowPosition,
}: {
  ctx: Context;
  screenToFlowPosition: (position: Point2D) => Point2D;
}) {
  const service = useMemo(() => getFolderPlacementService(ctx), [ctx]);
  const subscribe = useCallback(
    (notify: () => void) => service?.subscribe(notify) ?? (() => {}),
    [service],
  );
  const getPending = useCallback(() => service?.getPending() ?? null, [service]);
  const pending = useSyncExternalStore(subscribe, getPending, getPending);
  const workbench = useFolderWorkbench(ctx);

  const templateRef = useRef<{ key: string; item: CanvasItem } | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [overWorkbench, setOverWorkbench] = useState(false);
  const [canDrop, setCanDrop] = useState(false);

  const resetPreview = useCallback(() => {
    workbench?.cancelDrag();
    setPointer(null);
    setOverWorkbench(false);
    setCanDrop(false);
  }, [workbench]);

  useEffect(() => {
    if (!pending) {
      templateRef.current = null;
      resetPreview();
    }
  }, [pending, resetPreview]);

  useEffect(() => {
    return () => {
      getFolderWorkbench(ctx)?.cancelDrag();
      getFolderPlacementService(ctx)?.cancel();
    };
  }, [ctx]);

  const placementTemplate = useCallback(
    (target: FolderPlacementTarget): CanvasItem => {
      if (templateRef.current?.key === target.key) {
        return templateRef.current.item;
      }
      const state = ctx.canvasState.getState();
      const existing = target.canvasItemId ? state.items.get(target.canvasItemId) : undefined;
      const item =
        existing ??
        createFolderReferenceItem(target.sourcePath, { x: 0, y: 0 }, { title: target.title });
      templateRef.current = { key: target.key, item };
      return item;
    },
    [ctx],
  );

  if (!pending) return null;

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    setPointer({ x: event.clientX, y: event.clientY });
    const world = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    if (!workbench) {
      setOverWorkbench(false);
      setCanDrop(false);
      return;
    }
    if (!workbench.isDropRegion(world)) {
      workbench.cancelDrag();
      setOverWorkbench(false);
      setCanDrop(false);
      return;
    }
    const accepted = workbench.previewDrag(placementTemplate(pending), world);
    setOverWorkbench(true);
    setCanDrop(accepted);
    if (!accepted) workbench.cancelDrag();
  };

  const handlePointerLeave = () => {
    resetPreview();
  };

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const world = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    if (workbench?.isDropRegion(world)) {
      const accepted = workbench.dropDrag(placementTemplate(pending), world);
      workbench.cancelDrag();
      setOverWorkbench(false);
      setCanDrop(false);
      if (accepted) {
        service?.complete();
        setPointer(null);
      } else {
        ctx.ui.pushToast('此处不能分割主容器分区，请换个位置', 'warning', 1800);
      }
      return;
    }
    const state = ctx.canvasState.getState();
    let maxZ = 0;
    for (const item of state.items.values()) {
      maxZ = Math.max(maxZ, item.zIndex);
    }
    const item = createFolderReferenceItem(
      pending.sourcePath,
      {
        x: world.x - FOLDER_PLACEMENT_SIZE.width / 2,
        y: world.y - FOLDER_PLACEMENT_SIZE.height / 2,
      },
      {
        title: pending.title,
        size: FOLDER_PLACEMENT_SIZE,
        zIndex: maxZ + 1,
      },
    );
    ctx.emit('intent:add-items', { items: [item], select: true });
    workbench?.cancelDrag();
    service?.complete();
    setPointer(null);
    ctx.ui.pushToast(`已添加文件夹「${pending.title}」到画布`, 'success', 1600);
  };

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    workbench?.cancelDrag();
    service?.cancel();
  };

  return (
    <div
      className="fl-folder-placement-layer"
      data-testid="folder-placement-layer"
      data-folder-placement="copy"
      data-over-workbench={overWorkbench ? 'true' : undefined}
      data-can-drop={canDrop ? 'true' : undefined}
      aria-label={`放置文件夹 ${pending.title}：点击画布空白或主容器`}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    >
      {pointer ? (
        <div
          className="fl-folder-placement-chip"
          aria-hidden="true"
          style={{ left: pointer.x, top: pointer.y }}
        >
          <FolderPlusIcon size={13} aria-hidden="true" />
          <span className="fl-folder-placement-chip-title">{pending.title}</span>
          <small>
            {overWorkbench
              ? canDrop
                ? '点击放入主容器'
                : '此落点不可分割'
              : '点击放置到画布'}
          </small>
        </div>
      ) : null}
    </div>
  );
}
