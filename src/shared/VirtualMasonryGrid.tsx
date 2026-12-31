import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export interface VirtualMasonryRect {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  mediaHeight: number;
}

export interface VirtualMasonryGridProps<T> {
  items: readonly T[];
  mode: 'masonry' | 'justified';
  /** Target column width for masonry mode (default 200px). */
  cardWidth?: number;
  /** Target row height for justified mode (default 190px). */
  targetRowHeight?: number;
  gap?: number;
  overscanPx?: number;
  /** Fixed footer height beneath the media area (e.g. title + badge). */
  extraHeight?: number;
  className?: string;
  getKey: (item: T, index: number) => string;
  getAspectRatio: (item: T, index: number) => number;
  renderItem: (item: T, index: number, rect: VirtualMasonryRect) => ReactNode;
  onVisibleRangeChange?: (startIndex: number, endIndex: number, visibleItems: readonly T[]) => void;
}

interface ComputedLayout {
  rects: VirtualMasonryRect[];
  /** Sorted by ascending `y` so binary search culling is O(log N) for 100k+ items. */
  sortedByY: number[];
  /** Prefix max of `y + height` in `sortedByY` order for exact lower-bound culling. */
  prefixMaxBottom: number[];
  totalHeight: number;
}

function clampAspect(ar: number): number {
  if (!Number.isFinite(ar) || ar <= 0) return 4 / 3;
  return Math.max(0.3, Math.min(4.0, ar));
}

function computeMasonryLayout<T>(
  items: readonly T[],
  containerWidth: number,
  cardWidth: number,
  gap: number,
  extraHeight: number,
  getAspectRatio: (item: T, index: number) => number,
): ComputedLayout {
  const safeW = Math.max(120, containerWidth);
  const cols = Math.max(1, Math.floor((safeW + gap) / (Math.max(80, cardWidth) + gap)));
  const colWidth = (safeW - gap * (cols - 1)) / cols;
  const colHeights = new Array<number>(cols).fill(0);
  const rects: VirtualMasonryRect[] = new Array(items.length);

  for (let i = 0; i < items.length; i++) {
    let bestCol = 0;
    let bestH = colHeights[0]!;
    for (let c = 1; c < cols; c++) {
      if (colHeights[c]! < bestH) {
        bestH = colHeights[c]!;
        bestCol = c;
      }
    }
    const ar = clampAspect(getAspectRatio(items[i]!, i));
    const mediaHeight = Math.max(56, Math.round(colWidth / ar));
    const height = mediaHeight + extraHeight;
    const x = Math.round(bestCol * (colWidth + gap));
    const y = bestH;
    rects[i] = { index: i, x, y, width: Math.floor(colWidth), height, mediaHeight };
    colHeights[bestCol] = y + height + gap;
  }

  let totalHeight = 0;
  for (let c = 0; c < cols; c++) {
    if (colHeights[c]! > totalHeight) totalHeight = colHeights[c]!;
  }
  totalHeight = totalHeight > 0 ? totalHeight - gap : 0;

  return indexLayout(rects, totalHeight);
}

function computeJustifiedLayout<T>(
  items: readonly T[],
  containerWidth: number,
  targetRowHeight: number,
  gap: number,
  extraHeight: number,
  getAspectRatio: (item: T, index: number) => number,
): ComputedLayout {
  const safeW = Math.max(120, containerWidth);
  const targetH = Math.max(64, targetRowHeight);
  const rects: VirtualMasonryRect[] = new Array(items.length);

  let y = 0;
  let rowStart = 0;
  let arSum = 0;

  const flushRow = (start: number, end: number, stretch: boolean) => {
    const count = end - start;
    if (count <= 0) return;
    const availW = Math.max(40, safeW - gap * (count - 1));
    const computedH = stretch
      ? Math.max(64, Math.min(targetH * 1.9, Math.round(availW / Math.max(0.1, arSum))))
      : targetH;
    let x = 0;
    for (let i = start; i < end; i++) {
      const ar = clampAspect(getAspectRatio(items[i]!, i));
      const w =
        stretch && i === end - 1
          ? Math.max(40, safeW - x)
          : Math.max(40, Math.round(computedH * ar));
      rects[i] = {
        index: i,
        x,
        y,
        width: w,
        height: computedH + extraHeight,
        mediaHeight: computedH,
      };
      x += w + gap;
    }
    y += computedH + extraHeight + gap;
  };

  for (let i = 0; i < items.length; i++) {
    const ar = clampAspect(getAspectRatio(items[i]!, i));
    const count = i - rowStart + 1;
    const nextSum = arSum + ar;
    const estimatedW = nextSum * targetH + gap * (count - 1);
    arSum = nextSum;
    if (estimatedW >= safeW) {
      flushRow(rowStart, i + 1, true);
      rowStart = i + 1;
      arSum = 0;
    }
  }
  if (rowStart < items.length) {
    flushRow(rowStart, items.length, false);
  }

  return indexLayout(rects, y > 0 ? y - gap : 0);
}

function indexLayout(rects: VirtualMasonryRect[], totalHeight: number): ComputedLayout {
  const n = rects.length;
  const sortedByY = new Array<number>(n);
  for (let i = 0; i < n; i++) sortedByY[i] = i;
  // Masonry inserts are nearly sorted by Y, so sorting is very fast.
  sortedByY.sort((a, b) => rects[a]!.y - rects[b]!.y || rects[a]!.x - rects[b]!.x);

  const prefixMaxBottom = new Array<number>(n);
  let maxBottom = 0;
  for (let k = 0; k < n; k++) {
    const r = rects[sortedByY[k]!]!;
    const bottom = r.y + r.height;
    if (bottom > maxBottom) maxBottom = bottom;
    prefixMaxBottom[k] = maxBottom;
  }

  return { rects, sortedByY, prefixMaxBottom, totalHeight };
}

function findVisiblePositions(layout: ComputedLayout, minY: number, maxY: number): number[] {
  const { sortedByY, prefixMaxBottom, rects } = layout;
  const n = sortedByY.length;
  if (n === 0) return [];

  // Binary search first entry where prefixMaxBottom[k] >= minY
  let lo = 0;
  let hi = n - 1;
  let start = n;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (prefixMaxBottom[mid]! >= minY) {
      start = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  const out: number[] = [];
  for (let k = start; k < n; k++) {
    const idx = sortedByY[k]!;
    const r = rects[idx]!;
    if (r.y > maxY) break;
    if (r.y + r.height >= minY) {
      out.push(idx);
    }
  }
  return out;
}

/**
 * Pure-math zero-dependency virtualized Masonry & Justified layout grid.
 * Maintains constant DOM node count (~60–120 nodes) even for 100,000+ assets
 * and preserves the topmost visible anchor item when zooming card size.
 */
export function VirtualMasonryGrid<T>({
  items,
  mode,
  cardWidth = 200,
  targetRowHeight = 190,
  gap = 10,
  overscanPx = 400,
  extraHeight = 42,
  className,
  getKey,
  getAspectRatio,
  renderItem,
  onVisibleRangeChange,
}: VirtualMasonryGridProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);

  // Anchor tracking for stable zoom without scroll jumps
  const anchorRef = useRef<{ key: string; offsetRatio: number } | null>(null);
  const prevZoomRef = useRef(`${mode}:${cardWidth}:${targetRowHeight}`);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      setViewportWidth(el.clientWidth);
      setViewportHeight(el.clientHeight);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, []);

  const effectiveWidth = viewportWidth > 0 ? viewportWidth - 8 : 960;
  const effectiveHeight = viewportHeight > 0 ? viewportHeight : 720;

  const layout = useMemo(() => {
    if (items.length === 0) {
      return { rects: [], sortedByY: [], prefixMaxBottom: [], totalHeight: 0 };
    }
    return mode === 'justified'
      ? computeJustifiedLayout(items, effectiveWidth, targetRowHeight, gap, extraHeight, getAspectRatio)
      : computeMasonryLayout(items, effectiveWidth, cardWidth, gap, extraHeight, getAspectRatio);
  }, [items, mode, effectiveWidth, cardWidth, targetRowHeight, gap, extraHeight, getAspectRatio]);

  // Restore scroll position to anchored item when zoom / mode changes
  useLayoutEffect(() => {
    const zoomKey = `${mode}:${cardWidth}:${targetRowHeight}`;
    if (prevZoomRef.current === zoomKey) return;
    prevZoomRef.current = zoomKey;
    const el = containerRef.current;
    const anchor = anchorRef.current;
    if (!el || !anchor) return;
    for (let i = 0; i < items.length; i++) {
      if (getKey(items[i]!, i) === anchor.key) {
        const rect = layout.rects[i];
        if (rect) {
          const nextTop = Math.max(0, rect.y + anchor.offsetRatio * rect.height);
          el.scrollTop = nextTop;
          setScrollTop(nextTop);
        }
        break;
      }
    }
  }, [mode, cardWidth, targetRowHeight, items, layout, getKey]);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
  }, []);

  const visibleIndices = useMemo(() => {
    const minY = Math.max(0, scrollTop - overscanPx);
    const maxY = scrollTop + effectiveHeight + overscanPx;
    return findVisiblePositions(layout, minY, maxY);
  }, [layout, scrollTop, effectiveHeight, overscanPx]);

  // Record topmost item as scroll anchor
  useEffect(() => {
    if (visibleIndices.length === 0) return;
    let firstIdx = visibleIndices[0]!;
    for (const idx of visibleIndices) {
      const r = layout.rects[idx]!;
      if (r.y + r.height > scrollTop) {
        firstIdx = idx;
        break;
      }
    }
    const r = layout.rects[firstIdx];
    const item = items[firstIdx];
    if (r && item) {
      anchorRef.current = {
        key: getKey(item, firstIdx),
        offsetRatio: r.height > 0 ? Math.max(0, (scrollTop - r.y) / r.height) : 0,
      };
    }
  }, [visibleIndices, layout, scrollTop, items, getKey]);

  // Notify parent of visible index window for batched `asset-vault:fetch-window`
  useEffect(() => {
    if (!onVisibleRangeChange || visibleIndices.length === 0) return;
    let minIdx = visibleIndices[0]!;
    let maxIdx = visibleIndices[0]!;
    const slice: T[] = [];
    for (const idx of visibleIndices) {
      if (idx < minIdx) minIdx = idx;
      if (idx > maxIdx) maxIdx = idx;
      const it = items[idx];
      if (it !== undefined) slice.push(it);
    }
    onVisibleRangeChange(minIdx, maxIdx, slice);
  }, [visibleIndices, items, onVisibleRangeChange]);

  return (
    <div
      ref={containerRef}
      className={className}
      onScroll={handleScroll}
      style={{
        position: 'relative',
        overflowY: 'auto',
        overflowX: 'hidden',
        height: '100%',
        width: '100%',
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: `${Math.max(0, layout.totalHeight)}px`,
        }}
      >
        {visibleIndices.map((idx) => {
          const item = items[idx]!;
          const rect = layout.rects[idx]!;
          return (
            <div
              key={getKey(item, idx)}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: `${rect.width}px`,
                height: `${rect.height}px`,
                transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`,
                willChange: 'transform',
              }}
            >
              {renderItem(item, idx, rect)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
