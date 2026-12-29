export interface PanelSize {
  width: number;
  height: number;
}
export interface PanelRect extends PanelSize {
  x: number;
  y: number;
}
export type ResizeDirection = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
export type PanelGesture = 'move' | ResizeDirection;

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
const positive = (n: number) => Number.isFinite(n) && n > 0 ? n : 1;

function limits(bounds: PanelSize, min: PanelSize, margin: number) {
  const w = positive(bounds.width);
  const h = positive(bounds.height);
  const left = clamp(margin, 0, Math.floor((w - 1) / 2));
  const top = clamp(margin, 0, Math.floor((h - 1) / 2));
  const right = w - left;
  const bottom = h - top;
  return { left, top, right, bottom, minWidth: Math.min(positive(min.width), right - left),
    minHeight: Math.min(positive(min.height), bottom - top) };
}

/** Geometry always uses CSS pixels in the panel's own boundary, not canvas world units. */
export function fitPanel(rect: PanelRect, bounds: PanelSize, min: PanelSize, margin = 8): PanelRect {
  const l = limits(bounds, min, margin);
  const width = clamp(positive(rect.width), l.minWidth, l.right - l.left);
  const height = clamp(positive(rect.height), l.minHeight, l.bottom - l.top);
  return {
    x: clamp(Number.isFinite(rect.x) ? rect.x : l.left, l.left, l.right - width),
    y: clamp(Number.isFinite(rect.y) ? rect.y : l.top, l.top, l.bottom - height),
    width, height,
  };
}

export function centeredPanel(size: PanelSize, bounds: PanelSize, min: PanelSize, margin = 8): PanelRect {
  const rect = fitPanel({x: 0, y: 0, ...size}, bounds, min, margin);
  return fitPanel({ ...rect, x: (bounds.width - rect.width) / 2, y:(bounds.height - rect.height) / 2 },
    bounds, min, margin);
}

/** Keep the opposite edge fixed while dragging a handle and respect the effective minimum.
 * If the host is smaller than that minimum, fit to the host rather than overflow it. */
export function gestureRect(
  initial: PanelRect, gesture: PanelGesture, dx: number, dy: number,
  bounds: PanelSize, min: PanelSize, margin = 8,
): PanelRect {
  const r = fitPanel(initial, bounds, min, margin);
  if (gesture === 'move') return fitPanel({...r, x:r.x+dx, y:r.y+dy}, bounds, min, margin);
  const l = limits(bounds, min, margin);
  let left = r.x; let top = r.y; let right = r.x+r.width; let bottom=r.y+r.height;
  if (gesture.includes('w')) left=clamp(left+dx,l.left,right-l.minWidth);
  if (gesture.includes('e')) right=clamp(right+dx,left+l.minWidth,l.right);
  if (gesture.includes('n')) top=clamp(top+dy,l.top,bottom-l.minHeight);
  if (gesture.includes('s')) bottom=clamp(bottom+dy,top+l.minHeight,l.bottom);
  return {x:left,y:top,width:right-left,height:bottom-top};
}

export function isPanelRect(value: unknown): value is PanelRect {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<PanelRect>;
  return [r.x,r.y,r.width,r.height].every(v=>typeof v==='number' && Number.isFinite(v)) &&
    r.width! > 0 && r.height! > 0;
}
