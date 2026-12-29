import { useLayoutEffect, useRef } from 'react';
import type { HybridEntry } from './hybridPlan';
import { sharedCardAtlas, drawPaper } from './hybridCardAtlas';
import './hybridExperiment.css';

export type HybridCamera = {
  x: number;
  y: number;
  zoom: number;
  width: number;
  height: number;
  pixelRatio: number;
};
export function HybridPaperLayer({
  entries,
  camera,
  dimmed,
  overlap,
  zIndex,
  onUnavailable,
}: {
  entries: readonly HybridEntry[];
  camera: HybridCamera;
  dimmed: boolean;
  overlap: boolean;
  zIndex: number;
  onUnavailable: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { x, y, zoom, width, height, pixelRatio } = camera;
  const paintDimmed = dimmed && overlap;
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let frame = 0;
    const probe = document.createElement('span');
    Object.assign(probe.style, {
      position: 'absolute',
      visibility: 'hidden',
      pointerEvents: 'none',
    });
    canvas.parentElement?.appendChild(probe);
    const ink = (token: string) => {
      probe.style.color = token;
      return getComputedStyle(probe).color;
    };
    const render = () => {
      frame = 0;
      // Mirror only viewport dimensions; never allocate a full world image.
      const dpr = pixelRatio;
      const pixelsWide = Math.max(1, Math.ceil(width * dpr)),
        pixelsHigh = Math.max(1, Math.ceil(height * dpr));
      if (canvas.width !== pixelsWide) canvas.width = pixelsWide;
      if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;
      const actualDim = paintDimmed && !!canvas.closest('.fl-rf-stage[data-isolated-lineage]');
      const g = canvas.getContext('2d');
      if (!g) {
        onUnavailable();
        return;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, width, height);
      const paper = ink('var(--fl-node-bg,var(--card,#1a1d24))');
      const edge = ink('var(--fl-node-border,var(--border,#2b2f3a))');
      const bg = ink('var(--fl-canvas-bg,var(--background,#faf8ff))');
      const text = ink('var(--card-foreground,#e6e9ef)');
      const muted = ink('var(--muted-foreground,#94a3b8)');
      const colors = { paper, edge, bg, text, muted };
      const stage = canvas.closest('.fl-rf-stage') ?? canvas.parentElement ?? canvas;
      const atlas = overlap ? sharedCardAtlas(stage, zoom, dpr, colors) : null;
      g.translate(x, y);
      g.scale(zoom, zoom);
      for (const { node, minX: left, minY: top, maxX, maxY } of entries) {
        const w = maxX - left,
          h = maxY - top;
        g.globalAlpha = actualDim ? 0.25 : 1;
        const sprite = atlas?.get(node.data.item, w, h);
        if (sprite) {
          g.drawImage(
            sprite.sheet,
            sprite.x,
            sprite.y,
            sprite.width,
            sprite.height,
            left + sprite.offsetX,
            top + sprite.offsetY,
            sprite.width / sprite.scale,
            sprite.height / sprite.scale,
          );
        } else {
          // Bounded memory fallback preserves all real content; never omit a note.
          g.save();
          g.translate(left, top);
          drawPaper(g, node.data.item, w, h, colors);
          g.restore();
        }
      }
      g.globalAlpha = 1;
    };
    const paint = () => {
      try {
        render();
      } catch (error) {
        console.warn('[FileLane] 混合绘制已回退原生', error);
        onUnavailable();
      }
    };
    const contextLost = () => onUnavailable();
    canvas.addEventListener('contextlost', contextLost);
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    paint();
    const observer = new MutationObserver(schedule);
    for (let parent = canvas.parentElement; parent; parent = parent.parentElement) {
      // Viewport inline style moves at 60Hz and has its own subscribed camera.
      observer.observe(parent, {
        attributes: true,
        attributeFilter: overlap
          ? ['class', 'data-theme', 'data-isolated-lineage']
          : ['class', 'data-theme'],
      });
    }
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
    const media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener('contextlost', contextLost);
      media.removeEventListener('change', schedule);
      probe.remove();
    };
  }, [entries, x, y, zoom, width, height, pixelRatio, overlap, paintDimmed, onUnavailable]);
  return (
    <canvas
      aria-hidden="true"
      data-filelane-hybrid=""
      data-static-count={entries.length}
      data-hybrid-group-opacity={!overlap ? '' : undefined}
      ref={ref}
      style={{
        position: 'absolute',
        left: -x / zoom,
        top: -y / zoom,
        width: width / zoom,
        height: height / zoom,
        pointerEvents: 'none',
        zIndex,
      }}
    />
  );
}
