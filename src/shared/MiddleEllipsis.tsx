import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';
import { middleEllipsis } from './middleEllipsisText';
import './MiddleEllipsis.css';

type Entry = { text: string; width: number; previous?: string };
let observer: ResizeObserver | undefined;
let canvas: CanvasRenderingContext2D | null | undefined;
const entries = new Map<HTMLSpanElement, Entry>();
const pending = new Set<HTMLSpanElement>();
const widths = new Map<string, number>();
const labels = new Map<string, string>();
const CACHE_SIZE = 4096;
const PER_FRAME = 180;
let frame = 0;
let themeObserver: MutationObserver | undefined;

function remember<T>(map: Map<string, T>, key: string, value: T): T {
  if (map.size >= CACHE_SIZE) map.delete(map.keys().next().value!);
  map.set(key, value);return value;
}
function invalidate() {
  widths.clear();labels.clear();
  for (const [el, entry] of entries) { entry.previous = undefined;pending.add(el); }
  schedule();
}
function schedule() { if (!frame && pending.size) frame = requestAnimationFrame(flush); }
function metrics(el: HTMLSpanElement) {
  if (canvas === undefined) {
    try { canvas = document.createElement('canvas').getContext('2d'); }
    catch { canvas = null; }
  }
  if (!canvas) return null;
  const style = getComputedStyle(el);
  // Construct a valid Canvas font (without line-height) from actual computed
  // typography. Store the canonical font to share measurements of equal styles.
  canvas.font = [style.fontStyle || 'normal', style.fontWeight || '400',
    style.fontSize || '12px', style.fontFamily || 'sans-serif'].join(' ');
  const spacing = Number.parseFloat(style.letterSpacing) || 0;
  const signature = canvas.font + '|' + spacing;
  return { signature, measure: (text: string) => {
    const key = signature + '\0' + text;
    const old = widths.get(key);
    if (old !== undefined) return old;
    return remember(widths, key, canvas!.measureText(text).width + Math.max(0, Array.from(text).length - 1) * spacing);
  }};
}
function flush() {
  frame = 0;
  const writes: [HTMLSpanElement, string][] = [];
  let count = 0;
  for (const el of pending) {
    pending.delete(el);
    const entry = entries.get(el);
    if (!entry || !el.isConnected || !entry.width) continue;
    const m = metrics(el);
    if (m) {
      // Use layout (untransformed) content width. This avoids canvas zoom/DPI
      // confusing screen coordinates with the CSS font measurement.
      const width = Math.floor(entry.width * 4) / 4;
      const key = m.signature + '\0' + width + '\0' + entry.text;
      if (entry.previous !== key) {
        entry.previous = key;
        const fit = labels.get(key) ?? remember(labels, key, middleEllipsis(entry.text, width, m.measure));
        if (el.textContent !== fit) writes.push([el, fit]);
      }
    }
    if (++count >= PER_FRAME) break;
  }
  // Read first, then mutate simple text only. No per-label React renders,
  // canvas allocation, global handlers, or synchronous geometry reads.
  for (const [el, text] of writes) if (entries.has(el)) el.textContent = text;
  schedule();
}
function start() {
  if (observer || typeof ResizeObserver !== 'function') return;
  observer = new ResizeObserver(records => {
    for (const record of records) {
      const el = record.target as HTMLSpanElement;
      const entry = entries.get(el);
      if (entry) { entry.width = record.contentRect.width;pending.add(el); }
    }
    schedule();
  });
  document.fonts?.addEventListener('loadingdone', invalidate);
  window.addEventListener('resize', invalidate, { passive: true });
  if (typeof MutationObserver === 'function') {
    // One shared observer for global theme typography, not one per label.
    themeObserver = new MutationObserver(invalidate);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme','class'] });
    if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme','class'] });
  }
}
function stop() {
  observer?.disconnect();observer = undefined;
  document.fonts?.removeEventListener('loadingdone', invalidate);
  window.removeEventListener('resize', invalidate);
  themeObserver?.disconnect();themeObserver = undefined;
  cancelAnimationFrame(frame);frame = 0;pending.clear();
  // Fonts/theme may change while there are no labels on screen.
  widths.clear();labels.clear();
}
function observe(el: HTMLSpanElement, text: string): () => void {
  start();
  if (!observer) return () => {};
  entries.set(el, { text, width: 0 });
  observer.observe(el);
  return () => {
    observer?.unobserve(el);
    entries.delete(el);pending.delete(el);
    if (!entries.size) stop();
  };
}

export interface MiddleEllipsisProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  text: string;
}

/** A plain span with the original accessible name and width-fitted visual text. */
export function MiddleEllipsis({ text, className, title, ...rest }: MiddleEllipsisProps) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.textContent = text; // safe immediate fallback for changed file or unavailable canvas.
    return observe(el, text);
  }, [text]);
  return <span {...rest} ref={ref} className={['fl-middle-ellipsis',className].filter(Boolean).join(' ')}
    title={title??text} aria-label={rest['aria-label']??text}>{text}</span>;
}
export const FileNameLabel = MiddleEllipsis;
