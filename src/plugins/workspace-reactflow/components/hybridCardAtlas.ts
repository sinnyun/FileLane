import type { CanvasItem } from '@shared/domain';
import { noteWrapperAttributes } from '../logic/notePreview';

export type PaperInk = { paper: string; edge: string; bg: string; text: string; muted: string };
type Sprite = {
  sheet: HTMLCanvasElement;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  offsetX: number;
  offsetY: number;
};
type Tile = { item: CanvasItem; width: number; height: number; sprite: Sprite };
type Page = {
  canvas: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  x: number;
  y: number;
  row: number;
};
const side = 1024,
  maxPages = 10;

/** Each cached sprite is a single complete note (paper+labels) at tiny
 * projected size. It is not a board snapshot, input proxy or second graph.
 * Compositing alpha applies once to the whole note, even when they overlap. */
class CardAtlas {
  private pages: Page[] = [];
  private tiles = new Map<string, Tile>();
  private scratch: HTMLCanvasElement | null = null;
  readonly scale: number;
  readonly ink: PaperInk;
  constructor(scale: number, ink: PaperInk) {
    this.scale = scale;
    this.ink = ink;
  }
  private slot(w: number, h: number): { page: Page; x: number; y: number } | null {
    if (w > side || h > side) return null;
    let p = this.pages.at(-1);
    if (p && p.x + w > side) {
      p.x = 0;
      p.y += p.row;
      p.row = 0;
    }
    if (!p || p.y + h > side) {
      if (this.pages.length >= maxPages) return null;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = side;
      const g = canvas.getContext('2d');
      if (!g) return null;
      p = { canvas, g, x: 0, y: 0, row: 0 };
      this.pages.push(p);
    }
    const result = { page: p, x: p.x, y: p.y };
    p.x += w;
    p.row = Math.max(p.row, h);
    return result;
  }
  get(item: CanvasItem, w: number, h: number): Sprite | null {
    const old = this.tiles.get(item.id);
    if (old && old.item === item && old.width === w && old.height === h) return old.sprite;
    const r = this.scale,
      gutter = 2,
      width = Math.ceil((w + 4) * r) + 2 * gutter,
      height = Math.ceil((h + 24) * r) + 2 * gutter;
    let sheet: HTMLCanvasElement,
      x: number,
      y: number,
      cache = true;
    // A same-size content edit reuses its slot. Size churn remains bounded by
    // the page cap, and then uses a reusable offscreen one-card scratch.
    if (old && old.sprite.width === width && old.sprite.height === height) {
      ({ sheet, x, y } = old.sprite);
    } else {
      const slot = this.slot(width, height);
      if (slot) {
        sheet = slot.page.canvas;
        x = slot.x;
        y = slot.y;
      } else {
        cache = false;
        sheet = this.scratch ?? (this.scratch = document.createElement('canvas'));
        if (sheet.width !== width) sheet.width = width;
        if (sheet.height !== height) sheet.height = height;
        x = y = 0;
      }
    }
    const g = sheet.getContext('2d');
    if (!g) return null;
    g.save();
    g.clearRect(x, y, width, height);
    g.beginPath();
    g.rect(x, y, width, height);
    g.clip();
    g.translate(x + gutter + 2 * r, y + gutter + 22 * r);
    g.scale(r, r);
    drawPaper(g, item, w, h, this.ink);
    g.restore();
    const sprite = {
      sheet,
      x,
      y,
      width,
      height,
      scale: r,
      offsetX: -2 - gutter / r,
      offsetY: -22 - gutter / r,
    };
    if (cache) this.tiles.set(item.id, { item, width: w, height: h, sprite });
    return sprite;
  }
}
const atlases = new WeakMap<Element, { key: string; atlas: CardAtlas }>();
export function sharedCardAtlas(stage: Element, zoom: number, dpr: number, ink: PaperInk) {
  const wanted = zoom * dpr;
  // Quantized raster resolution avoids regenerating sprites at each wheel tick.
  const resolution = [0.075, 0.12, 0.18, 0.24].find((r) => r + 1e-6 >= wanted) ?? 0.24;
  const key = JSON.stringify([resolution, ink]);
  const previous = atlases.get(stage);
  if (previous?.key === key) return previous.atlas;
  const atlas = new CardAtlas(resolution, ink);
  atlases.set(stage, { key, atlas });
  return atlas;
}
export function drawPaper(
  g: CanvasRenderingContext2D,
  item: CanvasItem,
  w: number,
  h: number,
  ink: PaperInk,
) {
  g.beginPath();
  g.roundRect(0, 0, w, h, 14);
  g.fillStyle = ink.paper;
  g.fill();
  g.strokeStyle = ink.edge;
  g.lineWidth = 1;
  g.stroke();
  g.beginPath();
  g.moveTo(w - 16, 0);
  g.lineTo(w, 0);
  g.lineTo(w, 16);
  g.closePath();
  g.fillStyle = ink.bg;
  g.fill();
  g.strokeStyle = ink.edge;
  g.stroke();
  const attrs = noteWrapperAttributes(item);
  if (attrs['data-fl-note-text'] === undefined) {
    const prev = g.globalAlpha;
    g.globalAlpha = prev * 0.18;
    g.fillStyle = ink.muted;
    for (const [offset, ratio] of [
      [43, 0.77],
      [56, 0.65],
      [69, 0.48],
    ]) {
      g.beginPath();
      g.roundRect(16, offset, Math.max(1, w * ratio), 6, 3);
      g.fill();
    }
    g.globalAlpha = prev;
  }
  g.font = '12px monospace';
  g.textBaseline = 'top';
  g.fillStyle = ink.muted;
  g.fillText(attrs['data-fl-note-title'], 4, -19, Math.max(1, w - 8));
  g.fillStyle = ink.text;
  for (const [i, line] of attrs['data-fl-note-preview']
    .split('\n')
    .slice(0, Math.max(1, Math.floor(h / 26)))
    .entries()) {
    g.fillText(line, 4, 7 + i * 26, Math.max(1, w - 8));
  }
}
