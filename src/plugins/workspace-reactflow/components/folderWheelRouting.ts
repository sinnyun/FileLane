type Axis = 'x' | 'y';
type WheelIntent = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'shiftKey' | 'ctrlKey' | 'metaKey'>;
type Intent = { axis: Axis; delta: number };
const EDGE_EPSILON = 0.5;

export function folderWheelIntent(event: WheelIntent): Intent | null {
  // Chromium pinch-to-zoom is delivered as ctrl+wheel. Let XYFlow own it.
  if (event.ctrlKey || event.metaKey) return null;
  const x = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
  const y = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY;
  const axis = Math.abs(x) > Math.abs(y) ? 'x' : 'y';
  const delta = axis === 'x' ? x : y;
  return Number.isFinite(delta) && delta !== 0 ? { axis, delta } : null;
}

function overflowAllows(style: CSSStyleDeclaration, axis: Axis): boolean {
  const overflow = axis === 'x' ? style.overflowX : style.overflowY;
  return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay' ||
    (!overflow && /^(auto|scroll|overlay)$/.test(style.overflow));
}

function hasScrollOverflow(element: HTMLElement, axis: Axis): boolean {
  const length = axis === 'x' ? element.clientWidth : element.clientHeight;
  const extent = axis === 'x' ? element.scrollWidth : element.scrollHeight;
  return length > 0 && extent - length > EDGE_EPSILON && overflowAllows(getComputedStyle(element), axis);
}

type WheelOwner = { kind: 'scroll' | 'deck' | 'contain'; element: HTMLElement; intent: Intent };

export function findFolderWheelOwner(root: HTMLElement, target: EventTarget | null, event: WheelIntent): WheelOwner | null {
  const intent = folderWheelIntent(event);
  if (!intent || !(target instanceof Element)) return null;
  const region = target.closest<HTMLElement>('.fl-rf-folder-content');
  // Each actual hover region is isolated. Never look in a sibling grid/focus pane.
  if (!region || !root.contains(region) || region.closest('.fl-rf-folder-split') !== root) return null;

  let otherAxisOwner: HTMLElement | undefined;
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el instanceof HTMLElement) {
      if (el.hasAttribute('data-folder-wheel-deck') &&
          el.dataset[intent.delta > 0 ? 'wheelNext' : 'wheelPrevious'] === 'true') {
        // The deck's own native listener owns actual cover navigation.
        return { kind: 'deck', element: el, intent };
      }
      // A real scrolling viewport keeps the wheel at both ends of its range.
      // It must not fall through to an ancestor or the camera on the next tick.
      if (hasScrollOverflow(el, intent.axis)) return { kind: 'scroll', element: el, intent };
      if (!otherAxisOwner && hasScrollOverflow(el, intent.axis === 'x' ? 'y' : 'x')) {
        otherAxisOwner = el;
      }
    }
    if (el === region) break;
  }
  // Orthogonal trackpad/Shift motion over a scrolling viewport cannot
  // scroll on that axis, but is still part of the viewport's wheel session.
  return otherAxisOwner ? { kind: 'contain', element: otherAxisOwner, intent } : null;
}

/** Convert line/page devices into CSS scroll units without involving camera scale. */
function pixelDelta(event: WheelEvent, owner: WheelOwner): number {
  const { axis, delta } = owner.intent;
  if (event.deltaMode === 2) return delta * (axis === 'x' ? owner.element.clientWidth : owner.element.clientHeight);
  if (event.deltaMode === 1) {
    const line = Number.parseFloat(getComputedStyle(owner.element).lineHeight);
    return delta * (Number.isFinite(line) && line > 0 ? line : 16);
  }
  return delta;
}

/** Install ahead of XYFlow's bubbling d3 wheel listener. Ordinary wheel
 * input stays with a viewport that actually overflows, even at its edges.
 * Non-scrollable areas and explicit canvas zoom modifiers are untouched. */
export function bindFolderWheel(root: HTMLElement): () => void {
  const wheel = (event: WheelEvent) => {
    if (event.defaultPrevented) return;
    const owner = findFolderWheelOwner(root, event.target, event);
    if (!owner || owner.kind === 'deck') return;
    event.stopPropagation();
    // Prevent browser scroll chaining before applying to precisely this viewport.
    // An uncancelable browser wheel can still perform its native scroll, never canvas zoom.
    if (!event.cancelable) return;
    event.preventDefault();
    if (owner.kind === 'contain') return;
    const amount = pixelDelta(event, owner);
    const el = owner.element;
    if (owner.intent.axis === 'x') el.scrollLeft = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, el.scrollLeft + amount));
    else el.scrollTop = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + amount));
  };
  root.addEventListener('wheel', wheel, { capture: true, passive: false });
  return () => root.removeEventListener('wheel', wheel, true);
}