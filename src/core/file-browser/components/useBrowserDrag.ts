import {
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { suppressDragClick, wantsWindowsDrag } from '../../file-tools/nativeDrag';
import type { FileBrowserItem, FileBrowserViewProps } from '../types';
import { collectionTarget, type CollectionTarget } from '../../file-tools/collectionDrop';

type Drop = NonNullable<FileBrowserViewProps['onDropPaths']>;
const panes = new WeakMap<HTMLElement, Drop>();

/** HTML5 dragstart takes over the pointer until release. On Windows keep it
 * captured ourselves until we know whether the drop is internal or OLE. */
export function useBrowserDrag(
  scroll: RefObject<HTMLElement | null>,
  resetKey: FileBrowserViewProps['resetKey'],
  drop: Drop | undefined,
  start: ((items: FileBrowserItem[]) => void) | undefined,
  collect?: (target: CollectionTarget, items: FileBrowserItem[], source: HTMLElement) => void,
  resolveCopyTarget?: FileBrowserViewProps['resolveCopyTarget'],
) {
  const pending = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const pane = scroll.current;
    if (!pane || !drop || !start) return;
    panes.set(pane, drop);
    return () => {
      panes.delete(pane);
    };
  }, [scroll, drop, start]);
  const previousKey = useRef(resetKey);
  useLayoutEffect(() => {
    if (previousKey.current !== resetKey) pending.current?.();
    previousKey.current = resetKey;
  }, [resetKey]);
  useLayoutEffect(() => () => pending.current?.(), []);

  return (event: ReactPointerEvent<HTMLElement>, selection: () => FileBrowserItem[]) => {
    if (!start || event.button !== 0 || event.pointerType === 'touch' || event.defaultPrevented)
      return;
    const source = event.currentTarget;
    const control = (event.target as Element).closest(
      'input, textarea, select, button, a, [contenteditable=true]',
    );
    if (control && control !== source && source.contains(control)) return;
    pending.current?.();
    const { pointerId, clientX, clientY } = event;
    const pane = scroll.current;
    let items: FileBrowserItem[] | undefined;
    let ghost: HTMLElement | undefined;
    let hover: HTMLElement | undefined;
    let scrollFrame: number | undefined;
    let scrollTarget: HTMLElement | null = null;
    let springTimer: number | undefined;
    let springEl: HTMLElement | undefined;
    let speed = 0;
    const clearSpring = () => {
      if (springTimer !== undefined) {
        window.clearTimeout(springTimer);
        springTimer = undefined;
      }
      springEl = undefined;
    };
    const autoScroll = () => {
      scrollFrame = undefined;
      if (!scrollTarget || !speed || !scrollTarget.isConnected) return;
      const before = scrollTarget.scrollTop;
      scrollTarget.scrollTop += speed;
      if (before !== scrollTarget.scrollTop) scrollFrame = requestAnimationFrame(autoScroll);
    };

    const hit = (e: PointerEvent) => {
      const el = document.elementFromPoint?.(e.clientX, e.clientY);
      const collector = collectionTarget(el);
      if (collector) {
        if(!collect || !items || collector.element.contains(source) || items.some(item=>item.offline)) return;
        return {receive:()=>collect(collector,items!,source),element:collector.element,path:null,
          collect:true,label: collector.kind==='shelf'?'加入收集篮（仅引用）':'加入全局档案'};
      }
      if (resolveCopyTarget) {
        if (!el || !items || pane?.contains(el)) return;
        const dest = resolveCopyTarget(el, items);
        return dest && { element: dest.element, receive: () => dest.copy({x:e.clientX,y:e.clientY}), path: null, label: dest.label };
      }
      if (!el) return;
      // 1. Any explicit [data-drop-dir] anywhere in the window (breadcrumbs,
      //    sidebar quick-access/favorites/drives/tree, tabs, Miller columns, rows).
      const dir = el.closest<HTMLElement>('[data-drop-dir]');
      const targetPane = el.closest<HTMLElement>('.fl-fb-scroll');
      const paneDrop = targetPane ? panes.get(targetPane) : undefined;
      if (dir?.dataset.dropDir) {
        const path = dir.dataset.dropDir;
        const receive = paneDrop ?? drop;
        if (!receive) return;
        if (items?.some((item) => item.path === path)) return;
        if (dir === targetPane && pane === targetPane) return;
        return { receive, path, element: dir };
      }
      // 2. Pane background fallback (for dropping into opposite pane empty space).
      if (!targetPane || !paneDrop || pane === targetPane) return;
      return { receive: paneDrop, path: null, element: targetPane };
    };
    const cleanup = () => {
      pending.current = null;
      clearSpring();
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      pane?.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', cleanup);
      if (source.hasPointerCapture?.(pointerId)) source.releasePointerCapture(pointerId);
      if (hover) delete hover.dataset.dragHover;
      if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
      ghost?.remove();
      if (items) suppressDragClick();
    };
    const cancel = (e: PointerEvent) => {
      if (e.pointerId === pointerId) cleanup();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (items) {
          e.preventDefault();
          e.stopPropagation();
        }
        cleanup();
      }
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const target = items && hit(e);
      cleanup();
      if (items && target) {
        target.receive(
          items.map((item) => item.path),
          target.path,
          e.ctrlKey ? 'copy' : 'move',
        );
      }
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (!(e.buttons & 1)) {
        cleanup();
        return;
      }
      if (!items) {
        if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < 5) return;
        items = selection();
      }
      e.preventDefault();
      if ((!drop && !resolveCopyTarget && !collect) || wantsWindowsDrag(e)) {
        cleanup();
        start(items);
        return;
      }
      if (!ghost) {
        pane?.focus({ preventScroll: true });
        source.setPointerCapture?.(pointerId);
        ghost = document.createElement('div');
        ghost.className = 'fl-fb-drag-ghost';
        document.body.append(ghost);
      }
      const elUnder = document.elementFromPoint?.(e.clientX, e.clientY);
      scrollTarget = elUnder?.closest<HTMLElement>('.fl-fb-scroll') ?? null;
      const bounds = scrollTarget?.getBoundingClientRect();
      speed = bounds?.height
        ? e.clientY < bounds.top + 28
          ? -10
          : e.clientY > bounds.bottom - 28
            ? 10
            : 0
        : 0;
      if (speed && scrollFrame === undefined) scrollFrame = requestAnimationFrame(autoScroll);

      // Spring-loaded hover for tabs and collapsed tree folders (600ms).
      const springCandidate = elUnder?.closest<HTMLElement>('[data-drop-tab-id], [data-drop-expand]');
      if (springCandidate !== springEl) {
        clearSpring();
        if (springCandidate) {
          springEl = springCandidate;
          springTimer = window.setTimeout(() => {
            if (!springEl?.isConnected) return;
            if (springEl.hasAttribute('data-drop-tab-id')) {
              springEl.click();
            } else if (springEl.hasAttribute('data-drop-expand')) {
              const caret = springEl.querySelector<HTMLButtonElement>('.fl-bw-tree-caret');
              caret?.click();
            }
          }, 600);
        }
      }

      const target = hit(e);
      if (hover !== target?.element) {
        if (hover) delete hover.dataset.dragHover;
        hover = target?.element;
        if (hover) hover.dataset.dragHover = 'true';
      }
      const action = target?.label ?? (target?.collect ? '加入全局档案' : target ? (e.ctrlKey ? '复制' : '移动') : '拖到窗口外或按 Alt');
      const label = (items.length > 1 ? items.length + ' 项' : items[0]?.name) + ' · ' + action;
      if (ghost.textContent !== label) ghost.textContent = label;
      ghost.style.left =
        Math.max(0, Math.min(e.clientX + 14, window.innerWidth - ghost.offsetWidth)) + 'px';
      ghost.style.top = Math.min(e.clientY + 16, window.innerHeight - 38) + 'px';
    };
    pending.current = cleanup;
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    pane?.addEventListener('keydown', key, true);
    window.addEventListener('blur', cleanup);
  };
}
