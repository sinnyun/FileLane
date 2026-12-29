type Point = { x: number; y: number };
type Rect = { left: number; top: number; right: number; bottom: number };
type Phase = 'preview' | 'commit' | 'cancel';

export interface MarqueeSelectionOptions {
  /** Resolve only a real blank content viewport, never a card/control. */
  resolveViewport: (event: PointerEvent) => HTMLElement | null;
  itemSelector: string;
  /** Non-virtual DOM can refresh every mounted rect after page growth/reflow. */
  recordAllRendered?: boolean;
  itemKey: (item: HTMLElement) => string | undefined;
  getSelection: () => Iterable<string>;
  onSelectionChange: (keys: string[], viewport: HTMLElement, phase: Phase) => void;
  scope?: () => unknown;
}

const EPSILON = 0.5;
const THRESHOLD = 5; // screen pixels, independent of canvas zoom
const EDGE = 28;
const MAX_SCROLL_STEP = 20;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
const rect = (a: Point, b: Point): Rect => ({
  left: Math.min(a.x, b.x), top: Math.min(a.y, b.y),
  right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y),
});
const intersects = (a: Rect, b: Rect) =>
  Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
  Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
const number = (value: number, fallback: number) => value > 0 ? value : fallback;

function viewportGeometry(view: HTMLElement) {
  const bounds = view.getBoundingClientRect();
  // A React Flow viewport is CSS-transformed in world space; native scrolling
  // and layout units are unscaled. Browser views have scale=1.
  const sx = number(bounds.width / number(view.offsetWidth, number(view.clientWidth, bounds.width)), 1);
  const sy = number(bounds.height / number(view.offsetHeight, number(view.clientHeight, bounds.height)), 1);
  const left = bounds.left + view.clientLeft * sx;
  const top = bounds.top + view.clientTop * sy;
  const right = left + number(view.clientWidth * sx, bounds.width);
  const bottom = top + number(view.clientHeight * sy, bounds.height);
  return { left, top, right, bottom, sx, sy };
}
type Geometry = ReturnType<typeof viewportGeometry>;

function toContent(p: Point, view: HTMLElement, g: Geometry, clip = true): Point {
  const x = clip ? clamp(p.x, g.left, g.right) : p.x;
  const y = clip ? clamp(p.y, g.top, g.bottom) : p.y;
  return { x: (x - g.left) / g.sx + view.scrollLeft, y: (y - g.top) / g.sy + view.scrollTop };
}
function toScreen(p: Point, view: HTMLElement, g: Geometry): Point {
  return {
    x: clamp(g.left + (p.x - view.scrollLeft) * g.sx, g.left, g.right),
    y: clamp(g.top + (p.y - view.scrollTop) * g.sy, g.top, g.bottom),
  };
}
export function marqueeHasScrollOverflow(el: HTMLElement, axis: 'x' | 'y'): boolean {
  const style = getComputedStyle(el);
  const overflow = (axis === 'x' ? style.overflowX : style.overflowY) || style.overflow;
  if (!/^(auto|scroll|overlay)$/.test(overflow)) return false;
  return axis === 'x'
    ? el.clientWidth > 0 && el.scrollWidth - el.clientWidth > EPSILON
    : el.clientHeight > 0 && el.scrollHeight - el.clientHeight > EPSILON;
}
/** Protect native scrollbar gutter (including overlay scrollbars and scaled DOM). */
export function marqueeScrollbarHit(el: HTMLElement, x: number, y: number): boolean {
  if ((!marqueeHasScrollOverflow(el, 'x') && !marqueeHasScrollOverflow(el, 'y')) ||
      !el.clientWidth || !el.clientHeight || !el.offsetWidth || !el.offsetHeight) return false;
  const bounds = el.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return false;
  const localX = (x - bounds.left) * el.offsetWidth / bounds.width;
  const localY = (y - bounds.top) * el.offsetHeight / bounds.height;
  if (localX < 0 || localY < 0 || localX > el.offsetWidth || localY > el.offsetHeight) return false;
  const style = getComputedStyle(el);
  const css = (n: string) => Number.parseFloat(n) || 0;
  if (marqueeHasScrollOverflow(el, 'y')) {
    const leftBorder = css(style.borderLeftWidth), rightBorder = css(style.borderRightWidth);
    const leftTrack = el.clientLeft - leftBorder;
    const rightTrack = el.offsetWidth - el.clientLeft - el.clientWidth - rightBorder;
    if (leftTrack > EPSILON && localX >= leftBorder && localX <= el.clientLeft) return true;
    if (rightTrack > EPSILON && localX >= el.clientLeft + el.clientWidth &&
        localX <= el.offsetWidth - rightBorder) return true;
    if (leftTrack <= EPSILON && rightTrack <= EPSILON &&
        (style.direction === 'rtl' ? localX <= el.clientLeft + 8 : localX >= el.clientLeft + el.clientWidth - 8)) return true;
  }
  if (marqueeHasScrollOverflow(el, 'x')) {
    const bottomTrack = el.offsetHeight - el.clientTop - el.clientHeight - css(style.borderBottomWidth);
    if (localY >= el.clientTop + el.clientHeight - (bottomTrack > EPSILON ? 0 : 8)) return true;
  }
  return false;
}

function createOverlay() {
  const el = document.createElement('div');
  el.className = 'fl-marquee-selection';
  el.dataset.marqueeOverlay = 'true';
  el.setAttribute('aria-hidden', 'true');
  Object.assign(el.style, {
    position: 'fixed', zIndex: '9999', pointerEvents: 'none', boxSizing: 'border-box',
    border: '1px solid var(--fl-accent, var(--primary, #5b9dff))',
    background: 'rgba(91, 157, 255, 0.15)',
    backgroundColor: 'color-mix(in srgb, var(--fl-accent, var(--primary, #5b9dff)) 15%, transparent)',
  });
  document.body.append(el);
  return el;
}
type Gesture = {
  viewport: HTMLElement; pointerId: number; scope: unknown;
  start: Point; anchor: Point; current: Point; initial: string[];
  toggle: boolean; additive: boolean;
  // Geometry is kept in content coordinates by stable identity. As virtual
  // rows leave the viewport they still participate until the rectangle shrinks.
  items: Map<string, Rect>; keys: string[]; overlay?: HTMLElement;
};

export function bindMarqueeSelection(root: HTMLElement, options: MarqueeSelectionOptions): () => void {
  let gesture: Gesture | undefined;
  let frame = 0;
  let suppressClick = false;
  let suppressDoubleClick = false;
  let newPresses = 0;
  let clickTimer = 0;
  const valid = (g: Gesture) => root.isConnected && g.viewport.isConnected && root.contains(g.viewport) &&
    Object.is(options.scope?.(), g.scope);

  const markClick = () => {
    suppressClick = true; suppressDoubleClick = true; newPresses = 0;
    clearTimeout(clickTimer);
    clickTimer = window.setTimeout(() => { suppressClick = false; suppressDoubleClick = false; }, 300);
  };
  const click = (e: MouseEvent) => {
    if (!suppressClick || !(e.target instanceof Node) || !root.contains(e.target)) return;
    suppressClick = false;
    e.preventDefault(); e.stopImmediatePropagation();
  };
  const doubleClick = (e: MouseEvent) => {
    if (!suppressDoubleClick || !(e.target instanceof Node) || !root.contains(e.target)) return;
    suppressDoubleClick = false; clearTimeout(clickTimer);
    e.preventDefault(); e.stopImmediatePropagation();
  };
  const clean = (g: Gesture) => {
    gesture = undefined;
    cancelAnimationFrame(frame); frame = 0;
    g.viewport.removeEventListener('scroll', scroll);
    g.overlay?.remove();
    try {
      if (g.viewport.hasPointerCapture?.(g.pointerId)) g.viewport.releasePointerCapture?.(g.pointerId);
    } catch { /* The viewport may have already unmounted or lost capture. */ }
  };
  const cancel = () => {
    const g = gesture;
    if (!g) return;
    if (g.overlay) {
      options.onSelectionChange(valid(g) ? g.initial : [...options.getSelection()], g.viewport, 'cancel');
      markClick();
    }
    clean(g);
  };
  function update(g: Gesture) {
    const v = g.viewport, geo = viewportGeometry(v);
    // Snapshot every *rendered and visible* item using original file IDs.
    // A virtualized row which is not currently visible is not guessed from its index.
    if (options.recordAllRendered) g.items.clear();
    for (const item of v.querySelectorAll<HTMLElement>(options.itemSelector)) {
      const key = options.itemKey(item), b = item.getBoundingClientRect();
      if (!key || b.width <= 0 || b.height <= 0 || (!options.recordAllRendered && !intersects(geo, b))) continue;
      const a = toContent({ x: b.left, y: b.top }, v, geo, false);
      const z = toContent({ x: b.right, y: b.bottom }, v, geo, false);
      g.items.set(key, rect(a, z));
    }
    const target = toContent(g.current, v, geo);
    const selection = rect(g.anchor, target);
    const next = new Set(g.toggle || g.additive ? g.initial : []);
    for (const [key, bounds] of g.items) {
      if (!intersects(bounds, selection)) continue;
      if (g.toggle && next.has(key)) next.delete(key);
      else next.add(key);
    }
    const keys = [...next];
    if (keys.length !== g.keys.length || keys.some((key, i) => key !== g.keys[i])) {
      g.keys = keys;
      options.onSelectionChange(keys, v, 'preview');
    }
    if (g.overlay) {
      const preview = rect(toScreen(g.anchor, v, geo), toScreen(target, v, geo));
      Object.assign(g.overlay.style, { left: preview.left + 'px', top: preview.top + 'px',
        width: (preview.right - preview.left) + 'px', height: (preview.bottom - preview.top) + 'px' });
    }
  }
  const scrollDelta = (p: number, min: number, max: number) => {
    const edge = Math.min(EDGE, (max - min) / 3);
    if (edge <= 0) return 0;
    if (p < min + edge) return -MAX_SCROLL_STEP * clamp((min + edge - p) / edge, 0, 1);
    if (p > max - edge) return MAX_SCROLL_STEP * clamp((p - (max - edge)) / edge, 0, 1);
    return 0;
  };
  const schedule = () => {
    if (!frame && gesture?.overlay) frame = requestAnimationFrame(tick);
  };
  function tick() {
    frame = 0;
    const g = gesture;
    if (!g?.overlay) return;
    if (!valid(g)) { cancel(); return; }
    update(g);
    const v = g.viewport, geo = viewportGeometry(v);
    const x = marqueeHasScrollOverflow(v, 'x') ? scrollDelta(g.current.x, geo.left, geo.right) / geo.sx : 0;
    const y = marqueeHasScrollOverflow(v, 'y') ? scrollDelta(g.current.y, geo.top, geo.bottom) / geo.sy : 0;
    const previousX = v.scrollLeft, previousY = v.scrollTop;
    if (x) v.scrollLeft = clamp(previousX + x, 0, v.scrollWidth - v.clientWidth);
    if (y) v.scrollTop = clamp(previousY + y, 0, v.scrollHeight - v.clientHeight);
    // A later frame sees the new virtual slice; never discard earlier hits on scroll.
    if (v.scrollLeft !== previousX || v.scrollTop !== previousY) schedule();
  }
  function scroll() { schedule(); }
  function down(e: PointerEvent) {
    if (e.button !== 0 || e.pointerType === 'touch' || e.altKey || gesture) return;
    suppressClick = false;
    // One real click can be combined with a release-generated click by the OS.
    // A genuine new double-click requires two new presses, not one.
    if (suppressDoubleClick && ++newPresses >= 2) { suppressDoubleClick = false; clearTimeout(clickTimer); }
    const v = options.resolveViewport(e);
    if (!v || !root.contains(v) || !(e.target instanceof Element)) return;
    for (let node: Element | null = e.target; node && v.contains(node); node = node.parentElement) {
      if (node instanceof HTMLElement && marqueeScrollbarHit(node, e.clientX, e.clientY)) return;
      if (node === v) break;
    }
    const geo = viewportGeometry(v), p = { x: e.clientX, y: e.clientY };
    if (geo.right <= geo.left || geo.bottom <= geo.top || p.x < geo.left || p.x > geo.right ||
        p.y < geo.top || p.y > geo.bottom) return;
    const initial = [...options.getSelection()];
    gesture = { viewport: v, pointerId: e.pointerId, scope: options.scope?.(), initial,
      start: p, current: p, anchor: toContent(p, v, geo),
      toggle: e.ctrlKey || e.metaKey, additive: e.shiftKey, items: new Map(), keys: initial };
    // No preventDefault here: regular blank click/focus/active-pane semantics stay intact.
  }
  function move(e: PointerEvent) {
    const g = gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    if (!valid(g)) { cancel(); return; }
    g.current = { x: e.clientX, y: e.clientY };
    if (!g.overlay) {
      if (Math.hypot(g.current.x - g.start.x, g.current.y - g.start.y) < THRESHOLD) return;
      g.overlay = createOverlay();
      const focusable = g.viewport.closest<HTMLElement>('[tabindex]');
      if (focusable && root.contains(focusable)) focusable.focus({ preventScroll: true });
      try { g.viewport.setPointerCapture?.(g.pointerId); } catch { /* Window capture remains active. */ }
      g.viewport.addEventListener('scroll', scroll, { passive: true });
      window.getSelection()?.removeAllRanges();
    }
    e.preventDefault(); e.stopPropagation();
    update(g);
    schedule();
  }
  function up(e: PointerEvent) {
    const g = gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    if (!valid(g)) { cancel(); return; }
    if (!g.overlay) { clean(g); return; }
    g.current = { x: e.clientX, y: e.clientY };
    update(g);
    e.preventDefault(); e.stopPropagation();
    markClick();
    clean(g);
    options.onSelectionChange(g.keys, g.viewport, 'commit');
  }
  function lost(e: PointerEvent) {
    if (gesture && e.pointerId === gesture.pointerId) cancel();
  }
  function key(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !gesture) return;
    e.preventDefault(); e.stopImmediatePropagation();
    cancel();
  }
  root.addEventListener('pointerdown', down, true);
  // Window capture also precedes React Flow's ancestor capture handlers.
  window.addEventListener('click', click, true);
  window.addEventListener('dblclick', doubleClick, true);
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', lost, true);
  window.addEventListener('lostpointercapture', lost, true);
  root.addEventListener('keydown', key, true);
  window.addEventListener('blur', cancel);
  return () => {
    cancel();
    clearTimeout(clickTimer);
    root.removeEventListener('pointerdown', down, true);
    window.removeEventListener('click', click, true);
    window.removeEventListener('dblclick', doubleClick, true);
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', lost, true);
    window.removeEventListener('lostpointercapture', lost, true);
    root.removeEventListener('keydown', key, true);
    window.removeEventListener('blur', cancel);
  };
}
