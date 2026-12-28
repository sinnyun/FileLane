import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasItem } from '@shared/domain';
import { sharedCardAtlas, type PaperInk } from '../workspace-reactflow/components/hybridCardAtlas';

const color: PaperInk = { paper: '#222', edge: '#888', bg: '#111', text: '#fff', muted: '#aaa' };
const item = (id: string, title = 'note') => ({ id, title, metadata: {} }) as CanvasItem;
afterEach(() => vi.restoreAllMocks());
function stubCanvas() {
  const noop = vi.fn();
  const ctx = {
    save: noop,
    restore: noop,
    clearRect: noop,
    beginPath: noop,
    rect: noop,
    clip: noop,
    translate: noop,
    scale: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    moveTo: noop,
    lineTo: noop,
    closePath: noop,
    fillText: vi.fn(),
    globalAlpha: 1,
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ctx) as never);
  return ctx;
}
describe('experimental bounded note atlases', () => {
  it('shares quantized zoom/theme and reuses same-dimension edited tile without stale text', () => {
    const ctx = stubCanvas(),
      stage = document.createElement('div');
    const atlas = sharedCardAtlas(stage, 0.05, 1.5, color);
    expect(sharedCardAtlas(stage, 0.049, 1.5, { ...color })).toBe(atlas);
    const original = item('n1', 'first'),
      a = atlas.get(original, 160, 88)!;
    expect(a.offsetX).toBeLessThan(-2);
    expect(a.offsetY).toBeLessThan(-22);
    expect(atlas.get(original, 160, 88)).toBe(a);
    const updated = item('n1', 'updated'),
      b = atlas.get(updated, 160, 88)!;
    expect([b.sheet, b.x, b.y]).toEqual([a.sheet, a.x, a.y]);
    expect(ctx.fillText).toHaveBeenCalledWith('updated', 4, -19, 152);
    expect(sharedCardAtlas(stage, 0.05, 1.5, { ...color, text: '#000' })).not.toBe(atlas);
    expect(sharedCardAtlas(stage, 0.12, 2, color)).not.toBe(atlas);
  });
  it('caps atlas planes and uses one reusable complete-card scratch after capacity', () => {
    stubCanvas();
    const atlas = sharedCardAtlas(document.createElement('div'), 0.12, 2, color);
    // Oversized synthetic tiles force one per page to exercise the cap quickly.
    // Real eligible notes are much smaller at this zoom.
    const sheets = Array.from(
      { length: 13 },
      (_, i) => atlas.get(item('n' + i), 3000, 3000)!.sheet,
    );
    expect(new Set(sheets.slice(0, 10)).size).toBe(10);
    expect(sheets[10]).not.toBe(sheets[9]);
    expect(sheets[11]).toBe(sheets[10]);
    expect(sheets[12]).toBe(sheets[10]);
  });
});
