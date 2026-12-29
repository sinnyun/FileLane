import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export interface VirtualViewportStats {
  columns: number;
  visibleCount: number;
  loadedCount: number;
  remaining: number;
  atEnd: boolean;
}

export interface VirtualScrollGridProps<T> {
  items: readonly T[];
  columns: number;
  rowHeight: number;
  gap?: number;
  overscanRows?: number;
  /**
   * When set, overrides `columns` and dynamically computes how many fixed-width
   * tiles fit per row based on the container's measured width (`ResizeObserver`).
   */
  fixedItemWidth?: number;
  /** Fit as many flexible columns as possible while keeping this minimum width. */
  minItemWidth?: number;
  /** Reveal the selected row on selection or layout changes, without locking scrolling. */
  revealIndex?: number;
  className?: string;
  getKey: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => ReactNode;
  onVisibleItemsChange?: (visibleItems: readonly T[]) => void;
  onViewportStatsChange?: (stats: VirtualViewportStats) => void;
  onEndReached?: () => void;
  initialScrollTop?: number;
  onScrollTopChange?: (top:number)=>void;
}

/**
 * Lightweight zero-dependency virtualized grid/list renderer.
 * Keeps DOM node count O(visible viewport) even when browsing folders with
 * hundreds or thousands of direct children.
 */
export function VirtualScrollGrid<T>({
  items,
  columns,
  rowHeight,
  gap = 8,
  overscanRows = 2,
  fixedItemWidth,
  minItemWidth,
  revealIndex,
  className,
  getKey,
  renderItem,
  onVisibleItemsChange,
  onViewportStatsChange,
  onEndReached,
  initialScrollTop,
  onScrollTopChange,
}: VirtualScrollGridProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const lastEndCountRef = useRef(-1);
  const restoreTop=useRef(initialScrollTop??0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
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

  // Reset end-reached guard when list shrinks or reloads from scratch.
  useEffect(() => {
    if (items.length < lastEndCountRef.current) {
      lastEndCountRef.current = -1;
    }
  }, [items.length]);

  const safeCols = useMemo(() => {
    const width = fixedItemWidth ?? minItemWidth;
    if (width && width > 0) {
      if (viewportWidth <= 0) {
        return Math.max(1, Math.floor(columns));
      }
      return Math.max(1, Math.floor((viewportWidth + gap) / (width + gap)));
    }
    return Math.max(1, Math.floor(columns));
  }, [columns, fixedItemWidth, minItemWidth, gap, viewportWidth]);

  const rowStride = rowHeight + gap;
  const totalRows = Math.ceil(items.length / safeCols);
  const totalHeight = totalRows > 0 ? totalRows * rowStride - gap : 0;

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || revealIndex == null || revealIndex < 0 || revealIndex >= items.length) return;
    const top = Math.floor(revealIndex / safeCols) * rowStride;
    const height = viewportHeight || rowStride * 6;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowHeight > el.scrollTop + height) el.scrollTop = top + rowHeight - height;
    setScrollTop(el.scrollTop);
  }, [items.length, revealIndex, rowHeight, rowStride, safeCols, viewportHeight]);

  useLayoutEffect(()=>{
    const el=containerRef.current;
    if(!el||!restoreTop.current||!viewportHeight||!items.length)return;
    const max=Math.max(0,totalHeight-viewportHeight);
    const target=restoreTop.current;
    el.scrollTop=Math.min(target,max);setScrollTop(el.scrollTop);
    if(max>=target){restoreTop.current=0;}
    else if(onEndReached&&lastEndCountRef.current!==items.length){
      lastEndCountRef.current=items.length;onEndReached();
    }else if(!onEndReached){restoreTop.current=0;onScrollTopChange?.(el.scrollTop);}
  },[items.length,totalHeight,viewportHeight,onEndReached,onScrollTopChange]);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    setScrollTop(el.scrollTop);
    if(!restoreTop.current)onScrollTopChange?.(el.scrollTop);
    if (
      onEndReached &&
      items.length > 0 &&
      el.scrollTop + el.clientHeight >= el.scrollHeight - rowStride * 2 &&
      lastEndCountRef.current !== items.length
    ) {
      lastEndCountRef.current = items.length;
      onEndReached();
    }
  }, [items.length, onEndReached, rowStride,onScrollTopChange]);

  const { startIndex, endIndex, offsetY, visibleCount, remaining, atEnd } = useMemo(() => {
    if (items.length === 0) {
      return { startIndex: 0, endIndex: 0, offsetY: 0, visibleCount: 0, remaining: 0, atEnd: true };
    }
    // Fallback window for jsdom / unmeasured initial render so tests and
    // initial paint never mount unbounded DOM nodes.
    const effectiveHeight = viewportHeight > 0 ? viewportHeight : rowStride * 6;
    const rawStartRow = Math.floor(scrollTop / rowStride);
    const visibleRowCount = Math.max(1, Math.ceil(effectiveHeight / rowStride));
    const startRow = Math.max(0, rawStartRow - overscanRows);
    const endRow = Math.min(totalRows, rawStartRow + visibleRowCount + overscanRows);

    const exactFirstRow = Math.max(0, Math.floor(scrollTop / rowStride));
    const exactLastRow = Math.min(
      totalRows - 1,
      Math.floor((scrollTop + Math.max(0, effectiveHeight - 1)) / rowStride),
    );
    const visStart = exactFirstRow * safeCols;
    const visEnd = Math.min(items.length, (exactLastRow + 1) * safeCols);
    const maxScroll = Math.max(0, totalHeight - effectiveHeight);
    const computedRemaining = Math.max(0, items.length - visEnd);

    return {
      startIndex: startRow * safeCols,
      endIndex: Math.min(items.length, endRow * safeCols),
      offsetY: startRow * rowStride,
      visibleCount: Math.max(0, visEnd - visStart),
      remaining: computedRemaining,
      atEnd: computedRemaining === 0 || scrollTop >= maxScroll - 2,
    };
  }, [items.length, overscanRows, rowStride, safeCols, scrollTop, totalHeight, totalRows, viewportHeight]);

  const visibleSlice = useMemo(
    () => items.slice(startIndex, endIndex),
    [endIndex, items, startIndex],
  );

  useEffect(() => {
    if (onVisibleItemsChange && visibleSlice.length > 0) {
      onVisibleItemsChange(visibleSlice);
    }
  }, [onVisibleItemsChange, visibleSlice]);

  // Also proactively request more pages if the initial loaded slice doesn't
  // fill the resized viewport yet.
  useEffect(() => {
    if (
      onEndReached &&
      items.length > 0 &&
      viewportHeight > 0 &&
      totalHeight <= viewportHeight + rowStride &&
      lastEndCountRef.current !== items.length
    ) {
      lastEndCountRef.current = items.length;
      onEndReached();
    }
  }, [items.length, onEndReached, rowStride, totalHeight, viewportHeight]);

  useEffect(() => {
    if (onViewportStatsChange) {
      onViewportStatsChange({
        columns: safeCols,
        visibleCount,
        loadedCount: items.length,
        remaining,
        atEnd,
      });
    }
  }, [atEnd, items.length, onViewportStatsChange, remaining, safeCols, visibleCount]);

  return (
    <div
      ref={containerRef}
      className={className}
      onScroll={handleScroll}
      style={{ position: 'relative', overflowY: 'auto', overflowX: 'hidden' }}
    >
      <div style={{ position: 'relative', height: `${totalHeight}px`, width: '100%' }}>
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            transform: `translate3d(0, ${offsetY}px, 0)`,
            display: 'grid',
            gridTemplateColumns:
              fixedItemWidth && fixedItemWidth > 0
                ? `repeat(${safeCols}, ${fixedItemWidth}px)`
                : `repeat(${safeCols}, minmax(0, 1fr))`,
            justifyContent: fixedItemWidth && fixedItemWidth > 0 ? 'start' : undefined,
            gridAutoRows: `${rowHeight}px`,
            gap: `${gap}px`,
          }}
        >
          {visibleSlice.map((item, offset) => {
            const index = startIndex + offset;
            return (
              <div key={getKey(item, index)} style={{ minWidth: 0, minHeight: 0 }}>
                {renderItem(item, index)}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
