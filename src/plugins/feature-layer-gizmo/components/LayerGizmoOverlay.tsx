import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { Context } from 'cordis';
import type { CanvasItem, Viewport } from '@shared/domain';
import {
  computeAlignmentMoves,
  computeResizedItems,
  computeScreenBounds,
  computeWorldBounds,
  resizeBoundsFromHandle,
} from '../logic/geometry';
import type { AlignMode, GizmoHandle, SelectionBounds } from '../types';

const HANDLE_SIZE = 10;

const ALIGN_BUTTONS: ReadonlyArray<{ mode: AlignMode; label: string; title: string }> = [
  { mode: 'left', label: 'L', title: 'Align Left' },
  { mode: 'center', label: 'C', title: 'Align Center' },
  { mode: 'right', label: 'R', title: 'Align Right' },
  { mode: 'top', label: 'T', title: 'Align Top' },
  { mode: 'middle', label: 'M', title: 'Align Middle' },
  { mode: 'bottom', label: 'B', title: 'Align Bottom' },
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

export function LayerGizmoOverlay({ ctx }: { ctx: Context }) {
  const [selectedItems, setSelectedItems] = useState<CanvasItem[]>(() => getSelectedItems(ctx));
  const [viewport, setViewport] = useState<Viewport>(() => ctx.canvasState.getState().viewport);
  const dragRef = useRef<DragSession | null>(null);

  useEffect(() => {
    const sync = (): void => {
      setSelectedItems(getSelectedItems(ctx));
      setViewport(ctx.canvasState.getState().viewport);
    };
    sync();
    return ctx.canvasState.subscribe(sync);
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
      );
      const resizes = computeResizedItems(
        session.startItems,
        session.startBounds,
        nextBounds,
        session.handle,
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

  const worldBounds = useMemo(() => computeWorldBounds(selectedItems), [selectedItems]);
  const screenBounds = useMemo(
    () => computeScreenBounds(selectedItems, viewport),
    [selectedItems, viewport],
  );

  const startResize = useCallback(
    (handle: GizmoHandle, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (!worldBounds || selectedItems.length === 0) {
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
        startItems: selectedItems.map((item) => ({
          ...item,
          position: { ...item.position },
          size: { ...item.size },
        })),
      };
    },
    [selectedItems, viewport.zoom, worldBounds],
  );

  const applyAlignment = useCallback(
    (mode: AlignMode) => {
      const moves = computeAlignmentMoves(selectedItems, mode);
      if (moves.length > 0) {
        ctx.emit('intent:move-items', { moves });
      }
    },
    [ctx, selectedItems],
  );

  if (!screenBounds || !worldBounds || selectedItems.length === 0) {
    return null;
  }

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: 20,
      }}
    >
      <div
        data-testid="layer-gizmo-frame"
        className="pointer-events-none absolute box-border rounded-[2px] border border-primary ring-1 ring-background/40"
        style={{
          left: screenBounds.x,
          top: screenBounds.y,
          width: screenBounds.width,
          height: screenBounds.height,
        }}
      >
        {selectedItems.length >= 2 && (
          <div
            role="toolbar"
            aria-label="Align selected items"
            className="pointer-events-auto absolute bottom-[calc(100%+8px)] left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-md border border-border bg-popover/95 p-0.5 shadow-lg backdrop-blur-sm"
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
                className="h-5 min-w-[22px] cursor-pointer rounded border-0 bg-transparent px-1 text-[11px] font-semibold text-foreground transition-colors hover:bg-accent"
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {HANDLES.map(({ handle, cursor, left, top }) => (
          <button
            key={handle}
            type="button"
            aria-label={`Resize ${handle.toUpperCase()}`}
            onPointerDown={(event) => {
              startResize(handle, event);
            }}
            className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 rounded-[2px] border border-primary bg-card p-0 shadow-sm"
            style={{
              left,
              top,
              width: HANDLE_SIZE,
              height: HANDLE_SIZE,
              cursor,
            }}
          />
        ))}

        <div
          data-testid="layer-gizmo-hud"
          className="pointer-events-none absolute top-[calc(100%+6px)] left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-popover/95 px-1.5 py-0.5 text-[11px] tabular-nums text-foreground shadow-sm"
        >
          {Math.round(worldBounds.width)} × {Math.round(worldBounds.height)}
        </div>
      </div>
    </div>
  );
}
