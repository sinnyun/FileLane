import { useEffect, useLayoutEffect, useRef } from 'react';
import type { DragDropEvent } from '@tauri-apps/api/webview';
import type { FrontendKernel } from '../kernel/kernel';
import type { CollectionItem } from './collectionDrop';

export function archiveCollection(target: HTMLElement, paths: string[]) {
  const { group, tag } = target.dataset;
  return { paths, group, tag };
}

export type ExternalDropTarget =
  | { kind: 'shelf'; element: HTMLElement }
  | { kind: 'archive'; element: HTMLElement }
  | { kind: 'reference-image'; element: HTMLElement }
  | { kind: 'dir'; path: string; element: HTMLElement }
  | { kind: 'pick-dir'; element: HTMLElement }
  | { kind: 'favorite'; groupId: string | null; element: HTMLElement }
  | { kind: 'canvas'; element: HTMLElement }
  | { kind: 'library'; element: HTMLElement };

export type DropPoint = { x: number; y: number };
type Receiver = {
  accepts: (target: ExternalDropTarget) => boolean;
  drop: (paths: string[], target: ExternalDropTarget, point: DropPoint, items?: readonly CollectionItem[]) => void;
};

export function resolveExternalDropTarget(x: number, y: number): ExternalDropTarget | null {
  const el = typeof document !== 'undefined' && document.elementFromPoint?.(x, y);
  if (!el || el.closest('[hidden], [inert]')) return null;
  if (el.closest('.fl-drop-choice')) return null;
  const shelf = el.closest<HTMLElement>('[data-drop-shelf]');
  if (shelf) return { kind: 'shelf', element: shelf };
  const reference = el.closest<HTMLElement>('[data-drop-reference-image]');
  if (reference) return { kind: 'reference-image', element: reference };
  const archive = el.closest<HTMLElement>('[data-drop-archive]');
  if (archive) return { kind: 'archive', element: archive };

  // The library reuses file cards and breadcrumbs. They may describe a virtual or
  // locked archive, not a writable directory. Never transfer into them implicitly.
  const library = el.closest<HTMLElement>('[data-drop-library], [data-workspace="library"]');
  if (library) return { kind: 'library', element: library };
  const dir = el.closest<HTMLElement>('[data-drop-dir]');
  if (dir?.dataset.dropDir) return { kind: 'dir', path: dir.dataset.dropDir, element: dir };
  const emptyPane = el.closest('.fl-fb-scroll')?.closest<HTMLElement>('[data-drop-pick-dir]');
  if (emptyPane) return { kind: 'pick-dir', element: emptyPane };
  const fav = el.closest<HTMLElement>('[data-drop-fav]');
  if (fav) return { kind: 'favorite', groupId: fav.dataset.dropFav || null, element: fav };
  const canvas = el.closest<HTMLElement>('[data-drop-canvas]');
  return canvas ? { kind: 'canvas', element: canvas } : null;
}

export function createExternalDropRouter(
  receivers: Set<Receiver>,
  rejected: (target: ExternalDropTarget | null) => void,
) {
  let hovered: HTMLElement | null = null;
  const clear = () => {
    if (hovered) delete hovered.dataset.dragHover;
    hovered = null;
  };
  return {
    clear,
    receive(payload: DragDropEvent) {
      if (payload.type === 'leave') {
        clear();
        return;
      }
      // Wry provides physical coordinates relative to the client area. elementFromPoint
      // and React Flow both expect viewport CSS pixels; do not subtract the screen origin.
      const dpr = window.devicePixelRatio || 1;
      const point = { x: payload.position.x / dpr, y: payload.position.y / dpr };
      const hit = resolveExternalDropTarget(point.x, point.y);
      const candidates = [...receivers];
      const direct = hit && candidates.find(r => r.accepts(hit));
      // A directory decoration on a canvas node may have no browser receiver.
      const canvas = !direct && hit?.kind === 'dir' && !hit.element.closest('[data-external-browser]')
        ? hit.element.closest<HTMLElement>('[data-drop-canvas]') : null;
      const target: ExternalDropTarget | null = canvas ? { kind: 'canvas', element: canvas } : hit;
      const receiver = direct || (target && canvas && candidates.find(r => r.accepts(target)));
      if (payload.type === 'drop') {
        clear();
        if (!payload.paths.length) return;
        if (target && receiver) receiver.drop([...new Set(payload.paths)], target, point);
        else rejected(target);
        return;
      }
      const next = receiver && target ? target.element : null;
      if (hovered !== next) {
        clear();
        if (next) {
          next.dataset.dragHover = 'true';
          hovered = next;
        }
      }
    },
  };
}

const receivers = new Set<Receiver>();

/** Route a trusted in-app file selection through the same receiver as OLE. */
export function dispatchFileDrop(paths: string[], target: ExternalDropTarget, point: DropPoint, items?: readonly CollectionItem[]) {
  const receiver=[...receivers].find(r=>r.accepts(target));
  if(!receiver||!paths.length||!target.element.isConnected)return false;
  receiver.drop([...new Set(paths)],target,point,items);return true;
}

/** Workspace and panel lifetimes only register local recipients, not native listeners. */
export function useExternalFileDrop(
  enabled: boolean,
  accepts: Receiver['accepts'],
  drop: Receiver['drop'],
) {
  const latest = useRef({ accepts, drop });
  useLayoutEffect(() => {
    latest.current = { accepts, drop };
  });
  useLayoutEffect(() => {
    if (!enabled) return;
    const receiver: Receiver = {
      accepts: (target) => latest.current.accepts(target),
      drop: (...args) => latest.current.drop(...args),
    };
    receivers.add(receiver);
    return () => {
      receivers.delete(receiver);
    };
  }, [enabled]);
}

/** The main window owns one native listener throughout workspace switches. */
export function useExternalDropHost(kernel: FrontendKernel) {
  useEffect(() => {
    if (!kernel.bridge.isTauri()) return;
    let live = true;
    let dispose: (() => void) | undefined;
    const router = createExternalDropRouter(receivers, (target) => {
      kernel.ui.pushToast(
        target?.kind === 'library'
          ? '项目库不接收直接写入。要收录文件，请拖到「资产库」；要复制文件，请打开「浏览」中的目标目录。'
          : '这里不是文件接收区。请拖到已打开的浏览目录、收集篮、资产库或项目画布。',
        'warning',
      );
    });
    void import('@tauri-apps/api/webviewWindow')
      .then(({ getCurrentWebviewWindow }) => {
        if (!live) return;
        return getCurrentWebviewWindow().onDragDropEvent((e) => {
          if (live) router.receive(e.payload);
        });
      })
      .then((stop) => {
        if (!stop) return;
        if (!live) stop();
        else dispose = stop;
      })
      .catch(() => {
        if (live)
          kernel.ui.pushToast(
            '未能连接 Windows 文件拖入。可先在浏览中粘贴，或在资产库点「导入素材」。',
            'warning',
            6000,
          );
      });
    return () => {
      live = false;
      router.clear();
      dispose?.();
    };
  }, [kernel]);
}
