import type { AssistRect } from '@core/services/assist.service';

interface Line {
  value: number;
  order: number;
}
type Axis = 'x' | 'y';

function lines(rect: AssistRect, axis: Axis) {
  const start = rect[axis];
  const length = axis === 'x' ? rect.width : rect.height;
  return [start, start + length / 2, start + length];
}

function buildAxis(rects: readonly AssistRect[], axis: Axis) {
  // RealFlow resolves ties in input order, including equal guide coordinates.
  const first = new Map<number, number>();
  rects.forEach((rect, order) => {
    for (const value of lines(rect, axis)) if (!first.has(value)) first.set(value, order);
  });
  return Array.from(first, ([value, order]) => ({ value, order })).sort(
    (a, b) => a.value - b.value,
  );
}

function collect(index: Line[], value: number, orders: Set<number>) {
  let lo = 0,
    hi = index.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (index[mid]!.value < value) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0) orders.add(index[lo - 1]!.order);
  if (lo < index.length) orders.add(index[lo]!.order);
}

// Every best alignment must touch a nearest coordinate on one axis.
// Preserve distant collinear targets and leave snapping itself to RealFlow.
export function indexGuides(rects: readonly AssistRect[]) {
  const xs = buildAxis(rects, 'x'),
    ys = buildAxis(rects, 'y');
  return (moving: AssistRect) => {
    const orders = new Set<number>();
    for (const x of lines(moving, 'x')) collect(xs, x, orders);
    for (const y of lines(moving, 'y')) collect(ys, y, orders);
    return [...orders].sort((a, b) => a - b).map((i) => rects[i]!);
  };
}
