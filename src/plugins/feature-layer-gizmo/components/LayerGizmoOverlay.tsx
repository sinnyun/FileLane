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
        style={{
          position: 'absolute',
          left: screenBounds.x,
          top: screenBounds.y,
          width: screenBounds.width,
          height: screenBounds.height,
          border: '1px solid rgba(59, 130, 246, 0.9)',
          borderRadius: 2,
          boxShadow: '0 0 0 1px rgba(15, 23, 42, 0.35)',
          pointerEvents: 'none',
          boxSizing: 'border-box',
        }}
      >
        {selectedItems.length >= 2 && (
          <div
            role="toolbar"
            aria-label="Align selected items"
            style={{
              position: 'absolute',
              left: '50%',
              bottom: 'calc(100% + 8px)',
              transform: 'translateX(-50%)',
              display: 'flex',
              alignItems: 'center',
              gap: 2,
              padding: 3,
              borderRadius: 6,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              backgroundColor: 'rgba(15, 23, 42, 0.92)',
              boxShadow: '0 6px 16px rgba(0, 0, 0, 0.35)',
              pointerEvents: 'auto',
            }}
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
                style={{
                  minWidth: 22,
                  height: 20,
                  padding: '0 4px',
                  border: 'none',
                  borderRadius: 4,
                  background: 'transparent',
                  color: '#e2e8f0',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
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
            style={{
              position: 'absolute',
              left,
              top,
              width: HANDLE_SIZE,
              height: HANDLE_SIZE,
              padding: 0,
              transform: 'translate(-50%, -50%)',
              borderRadius: 2,
              border: '1px solid #3b82f6',
              backgroundColor: '#f8fafc',
              cursor,
              pointerEvents: 'auto',
              boxShadow: '0 1px 3px rgba(0, 0, 0, 0.35)',
            }}
          />
        ))}

        <div
          data-testid="layer-gizmo-hud"
          style={{
            position: 'absolute',
            left: '50%',
            top: 'calc(100% + 6px)',
            transform: 'translateX(-50%)',
            padding: '2px 6px',
            borderRadius: 4,
            backgroundColor: 'rgba(15, 23, 42, 0.9)',
            color: '#f8fafc',
            fontSize: 11,
            fontVariantNumeric: 'tabular-nums',
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
          }}
        >
          {Math.round(worldBounds.width)} × {Math.round(worldBounds.height)}
        </div>
      </div>
    </div>
  );
}
