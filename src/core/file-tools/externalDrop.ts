import { useEffect, useRef } from 'react';

export function archiveCollection(target: HTMLElement, paths: string[]) {
  const { group, tag } = target.dataset;
  return { paths, group, tag };
}

export type ExternalDropTarget =
  | { kind: 'archive'; element: HTMLElement }
  | { kind: 'dir'; path: string; element: HTMLElement }
  | { kind: 'favorite'; groupId: string | null; element: HTMLElement }
  | { kind: 'canvas'; element: HTMLElement }
  | { kind: 'library'; element: HTMLElement };

export function resolveExternalDropTarget(x: number, y: number): ExternalDropTarget | null {
  if (typeof document === 'undefined' || !document.elementFromPoint) return null;
  const el = document.elementFromPoint(x, y);
  if (!el) return null;

  const archive = el.closest<HTMLElement>('[data-drop-archive]');
  if (archive) return { kind: 'archive', element: archive };

  const dirEl = el.closest<HTMLElement>('[data-drop-dir]');
  if (dirEl?.dataset.dropDir) {
    return { kind: 'dir', path: dirEl.dataset.dropDir, element: dirEl };
  }

  const favEl = el.closest<HTMLElement>('[data-drop-fav]');
  if (favEl) {
    return { kind: 'favorite', groupId: favEl.dataset.dropFav || null, element: favEl };
  }

  const canvasEl = el.closest<HTMLElement>('[data-drop-canvas]');
  if (canvasEl) {
    return { kind: 'canvas', element: canvasEl };
  }

  const libEl = el.closest<HTMLElement>('[data-drop-library]');
  if (libEl) {
    return { kind: 'library', element: libEl };
  }

  return null;
}

export function useExternalFileDrop(
  enabled: boolean,
  onDrop: (
    paths: string[],
    target: ExternalDropTarget,
    position: { x: number; y: number },
  ) => void,
) {
  const onDropRef = useRef(onDrop);
  useEffect(() => {
    onDropRef.current = onDrop;
  }, [onDrop]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    let hovered: HTMLElement | null = null;

    const clearHover = () => {
      if (hovered) {
        delete hovered.dataset.dragHover;
        hovered = null;
      }
    };

    const toCssPos = (pos: { x: number; y: number }) => {
      const dpr = window.devicePixelRatio || 1;
      return { x: pos.x / dpr, y: pos.y / dpr };
    };

    void import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (!alive) return;
          const payload = event.payload;
          if (payload.type === 'enter' || payload.type === 'over') {
            const pt = toCssPos(payload.position);
            const target = resolveExternalDropTarget(pt.x, pt.y);
            if (hovered !== (target?.element ?? null)) {
              clearHover();
              if (target) {
                hovered = target.element;
                hovered.dataset.dragHover = 'true';
              }
            }
          } else if (payload.type === 'leave') {
            clearHover();
          } else if (payload.type === 'drop') {
            const pt = toCssPos(payload.position);
            const target = resolveExternalDropTarget(pt.x, pt.y);
            clearHover();
            if (target && payload.paths.length > 0) {
              onDropRef.current(payload.paths, target, pt);
            }
          }
        }),
      )
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {
        // Not running inside a Tauri webview with drag-drop support.
      });

    return () => {
      alive = false;
      clearHover();
      unlisten?.();
    };
  }, [enabled]);
}
