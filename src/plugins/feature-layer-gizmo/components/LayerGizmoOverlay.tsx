import { ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, ArrowDownIcon, Columns2Icon, LayoutGridIcon } from '@shared/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { Context } from 'cordis';
import type { CanvasCoordinates } from '@core/services/ui.service';
import type { CanvasItem, Point2D, Viewport } from '@shared/domain';
import {
  computeAlignmentMoves,
  computeResizedItems,
  computeScreenBounds,
  computeWorldBounds,
  resizeBoundsFromHandle,
} from '../logic/geometry';
import type { AlignMode, GizmoHandle, SelectionBounds } from '../types';

const HANDLE_SIZE = 10;
const ALIGN_ICONS = {left:ArrowLeftIcon,center:Columns2Icon,right:ArrowRightIcon,
  top:ArrowUpIcon,middle:LayoutGridIcon,bottom:ArrowDownIcon};

const ALIGN_BUTTONS: ReadonlyArray<{ mode: AlignMode; label: string; title: string }> = [
  { mode: 'left', label: '左', title: '左对齐' },
  { mode: 'center', label: '中', title: '水平居中' },
  { mode: 'right', label: '右', title: '右对齐' },
  { mode: 'top', label: '顶', title: '顶部对齐' },
  { mode: 'middle', label: '垂', title: '垂直居中' },
  { mode: 'bottom', label: '底', title: '底部对齐' },
];

const HANDLES: ReadonlyArray<{
  handle: GizmoHandle;
  cursor: string;
  left: string;
  top: string;
}> = [
  { handle: 'nw', cursor: 'nwse-resize', left: '0%', top: '0%' },
  { handle: 'ne', cursor: 'nesw-resize', left: '100%', top: '0%' },
  { handle: 'sw', cursor: 'nesw-resize', left: '0%', top: '100%' },
  { handle: 'se', cursor: 'nwse-resize', left: '100%', top: '100%' },
];

interface DragSession {
  handle: GizmoHandle;
  startClientX: number;
  startClientY: number;
  startZoom: number;
  startBounds: SelectionBounds;
  startItems: CanvasItem[];
  keepAspectRatio: boolean;
}

function getSelectedItems(ctx: Context): CanvasItem[] {
  const { items, selection } = ctx.canvasState.getState();
  const result: CanvasItem[] = [];
  for (const id of selection) {
    const item = items.get(id);
    if (item) {
      result.push(item);
    }
  }
  return result;
}

function hasNativeNodeResizer(item: CanvasItem): boolean {
  if (item.metadata.cardType === 'version-stack') {
    return true;
  }
  if (Array.isArray(item.metadata.versions) && item.metadata.versions.length >= 2) {
    return true;
  }
  if (item.metadata.cardType === 'color-swatch' || item.metadata.cardType === 'audio') {
    return false;
  }
  if (item.kind === 'image') {
    return true;
  }
  if (item.kind === 'folder' || item.kind === 'group') {
    return item.metadata.folderCapsule !== true;
  }
  return false;
}

export function LayerGizmoOverlay({
  ctx,
  canvas,
}: {
  ctx: Context;
  canvas?: CanvasCoordinates;
}) {
  const isWorldSpace = Boolean(canvas);
  const [selectedItems, setSelectedItems] = useState<CanvasItem[]>(() => getSelectedItems(ctx));
  const [viewport, setViewport] = useState<Viewport>(() => ctx.canvasState.getState().viewport);
  const [dragPositions, setDragPositions] = useState<ReadonlyMap<string, Point2D>>(
    () => new Map(),
  );
  const dragRef = useRef<DragSession | null>(null);

  useEffect(() => {
    const syncSelection = (): void => {
      const next = getSelectedItems(ctx);
      setSelectedItems(next);
      if (next.length > 0) {
        setViewport(ctx.canvasState.getState().viewport);
      } else {
        setDragPositions((prev) => (prev.size === 0 ? prev : new Map()));
      }
    };
    syncSelection();
    const unsubGraph = ctx.canvasState.subscribeNonViewport(syncSelection);
    const unsubViewport = ctx.canvasState.subscribeViewport((nextViewport) => {
      if (ctx.canvasState.getState().selection.size > 0) {
        setViewport(nextViewport);
      }
    });
    const unsubDrag = ctx.on('canvas:drag-positions', ({ positions }) => {
      if (positions.length === 0) {
        setDragPositions((prev) => (prev.size === 0 ? prev : new Map()));
        return;
      }
      const selection = ctx.canvasState.getState().selection;
      if (selection.size === 0) {
        return;
      }
      const next = new Map<string, Point2D>();
      for (const entry of positions) {
        if (selection.has(entry.id)) {
          next.set(entry.id, entry.position);
        }
      }
      if (next.size > 0) {
        setDragPositions(next);
      }
    });
    return () => {
      unsubGraph();
      unsubViewport();
      unsubDrag();
    };
  }, [ctx]);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent): void => {
      const session = dragRef.current;
      if (!session) {
        return;
      }
      const zoom = session.startZoom || 1;
      const deltaWorldX = (event.clientX - session.startClientX) / zoom;
      const deltaWorldY = (event.clientY - session.startClientY) / zoom;

      const nextBounds = resizeBoundsFromHandle(
        session.startBounds,
        session.handle,
        deltaWorldX,
        deltaWorldY,
        undefined,
        session.keepAspectRatio,
      );
      const resizes = computeResizedItems(
        session.startItems,
        session.startBounds,
        nextBounds,
        session.handle,
        undefined,
        session.keepAspectRatio,
      );
      if (resizes.length > 0) {
        ctx.emit('intent:resize-items', { resizes });
      }
    };

    const handlePointerUp = (): void => {
      dragRef.current = null;
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [ctx]);

  const effectiveItems = useMemo(() => {
    if (dragPositions.size === 0) {
      return selectedItems;
    }
    let changed = false;
    const next = selectedItems.map((item) => {
      const dragPos = dragPositions.get(item.id);
      if (!dragPos) {
        return item;
      }
      changed = true;
      return { ...item, position: dragPos };
    });
    return changed ? next : selectedItems;
  }, [selectedItems, dragPositions]);

  const worldBounds = useMemo(() => computeWorldBounds(effectiveItems), [effectiveItems]);
  const screenBounds = useMemo(
    () => computeScreenBounds(effectiveItems, viewport),
    [effectiveItems, viewport],
  );

  const lockAspectRatio = useMemo(
    () => effectiveItems.some((item) => item.kind === 'image'),
    [effectiveItems],
  );
  const isAllLocked = useMemo(
    () => effectiveItems.length > 0 && effectiveItems.every((item) => item.metadata.locked === true),
    [effectiveItems],
  );

  const startResize = useCallback(
    (handle: GizmoHandle, event: ReactPointerEvent<HTMLButtonElement>) => {
      const unlockedItems = effectiveItems.filter((item) => item.metadata.locked !== true);
      if (!worldBounds || unlockedItems.length === 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dragRef.current = {
        handle,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startZoom: viewport.zoom || 1,
        startBounds: worldBounds,
        startItems: unlockedItems.map((item) => ({
          ...item,
          position: { ...item.position },
          size: { ...item.size },
        })),
        keepAspectRatio: unlockedItems.some((item) => item.kind === 'image'),
      };
    },
    [effectiveItems, viewport.zoom, worldBounds],
  );

  const applyAlignment = useCallback(
    (mode: AlignMode) => {
      const unlockedMoves = computeAlignmentMoves(effectiveItems, mode).filter((move) => {
        const target = effectiveItems.find((item) => item.id === move.id);
        return target !== undefined && target.metadata.locked !== true;
      });
      if (unlockedMoves.length > 0) {
        ctx.emit('intent:move-items', { moves: unlockedMoves });
      }
    },
    [ctx, effectiveItems],
  );

  if (!screenBounds || !worldBounds || effectiveItems.length === 0) {
    return null;
  }

  // Inside the React Flow world overlay, single resizable nodes already render
  // their own in-layer NodeResizer; skip the duplicate square gizmo frame.
  if (isWorldSpace && effectiveItems.length === 1 && hasNativeNodeResizer(effectiveItems[0]!)) {
    return null;
  }

  const frameBox = isWorldSpace ? worldBounds : screenBounds;
  // The world overlay lives next to the entire node scene. Move only its
  // compositor transform during a drag instead of relaying out its handles.
  // Idle and screen-space frames retain their original geometry.
  const translateFrame = isWorldSpace && dragPositions.size > 0;
  const invZoom = isWorldSpace && viewport.zoom > 0 ? 1 / viewport.zoom : 1;

  return (
    <div
      style={
        isWorldSpace
          ? {
              position: 'absolute',
              left: 0,
              top: 0,
              width: 0,
              height: 0,
              pointerEvents: 'none',
              zIndex: 20,
            }
          : {
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              overflow: 'hidden',
              zIndex: 20,
            }
      }
    >
      <div
        data-testid="layer-gizmo-frame"
        className="pointer-events-none absolute box-border rounded-[2px] border border-primary ring-1 ring-background/40"
        style={{
          left: translateFrame ? 0 : frameBox.x,
          top: translateFrame ? 0 : frameBox.y,
          transform: translateFrame
            ? `translate3d(${frameBox.x}px, ${frameBox.y}px, 0)`
            : undefined,
          width: frameBox.width,
          height: frameBox.height,
        }}
      >
        {selectedItems.length >= 2 && (
          <div
            role="toolbar"
            aria-label="对齐所选项目"
            className={`pointer-events-auto absolute bottom-[calc(100%+8px)] left-1/2 flex items-center gap-0.5 rounded-md border border-border bg-popover/95 p-0.5 shadow-lg backdrop-blur-sm${isWorldSpace ? '' : ' -translate-x-1/2'}`}
            style={
              isWorldSpace
                ? {
                    transform: `translateX(-50%) scale(${invZoom})`,
                    transformOrigin: 'bottom center',
                  }
                : undefined
            }
          >
            {ALIGN_BUTTONS.map(({ mode, label, title }) => (
              <button
                key={mode}
                type="button"
                title={title}
                aria-label={title}
                onClick={() => {
                  applyAlignment(mode);
                }}
                className="inline-flex items-center gap-0.5 h-5 min-w-[22px] cursor-pointer rounded border-0 bg-transparent px-1 text-[11px] font-semibold text-foreground transition-colors hover:bg-accent"
              >
                {(() => {const AlignIcon=ALIGN_ICONS[mode];return <AlignIcon size={11} aria-hidden="true" />;})()}{label}
              </button>
            ))}
          </div>
        )}

        {!isAllLocked &&
          HANDLES.map(({ handle, cursor, left, top }) => (
          <button
            key={handle}
            type="button"
            aria-label={`调整大小 ${handle.toUpperCase()}`}
            onPointerDown={(event) => {
              startResize(handle, event);
            }}
            className={`pointer-events-auto absolute rounded-[2px] border border-primary bg-card p-0 shadow-sm${isWorldSpace ? '' : ' -translate-x-1/2 -translate-y-1/2'}`}
            style={{
              left,
              top,
              width: HANDLE_SIZE,
              height: HANDLE_SIZE,
              cursor,
              ...(isWorldSpace ? { transform: `translate(-50%, -50%) scale(${invZoom})` } : {}),
            }}
          />
        ))}

        <div
          data-testid="layer-gizmo-hud"
          className={`pointer-events-none absolute top-[calc(100%+6px)] left-1/2 whitespace-nowrap rounded bg-popover/95 px-1.5 py-0.5 text-[11px] tabular-nums text-foreground shadow-sm${isWorldSpace ? '' : ' -translate-x-1/2'}`}
          style={
            isWorldSpace
              ? {
                  transform: `translateX(-50%) scale(${invZoom})`,
                  transformOrigin: 'top center',
                }
              : undefined
          }
        >
          {Math.round(worldBounds.width)} × {Math.round(worldBounds.height)}
          {lockAspectRatio ? ' · 等比' : ''}
        </div>
      </div>
    </div>
  );
}
