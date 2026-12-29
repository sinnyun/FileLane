import type { DividerFrame } from '../logic/layout';

export type ResizeEdge = 'right' | 'bottom' | 'corner' | DividerFrame;

/** Only chrome compensates for zoom. Folder sizes and thumbnail demand stay in world coordinates. */
export function bindWorkbenchZoom(host: HTMLElement, getZoom: () => number, watch: (fn: () => void) => () => void) {
  let lastScale = '', lastDetail = '';
  const refresh = () => {
    const zoom = getZoom();
    if (!Number.isFinite(zoom) || zoom <= 0) return;
    const scale = Math.max(1, Math.min(2.6, 1 / zoom)).toFixed(2);
    const detail = zoom < 0.56 ? 'overview' : zoom < 0.82 ? 'compact' : 'regular';
    if (lastScale !== scale) { host.style.setProperty('--fl-wb-ui', scale); lastScale = scale; }
    if (lastDetail !== detail) { host.dataset.workbenchDetail = detail; lastDetail = detail; }
  };
  refresh();
  const off = watch(refresh);
  return () => {
    off();
    host.style.removeProperty('--fl-wb-ui');
    delete host.dataset.workbenchDetail;
  };
}

export function keyboardResizeDelta(edge: ResizeEdge, key: string, large: boolean): { x: number; y: number } | null {
  const amount = large ? 64 : 16;
  const axis = typeof edge === 'object' ? edge.axis : edge === 'right' ? 'x' : edge === 'bottom' ? 'y' : 'both';
  if (axis !== 'y' && (key === 'ArrowLeft' || key === 'ArrowRight')) return { x: key === 'ArrowRight' ? amount : -amount, y: 0 };
  if (axis !== 'x' && (key === 'ArrowUp' || key === 'ArrowDown')) return { x: 0, y: key === 'ArrowDown' ? amount : -amount };
  return null;
}