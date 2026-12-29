import { describe, expect, it } from 'vitest';
import { buildFolderColorMap } from './folderColors';
import { createLayout, expandChild, insertPane, layoutFrames, movePane, removePane, resizeDivider, resizeOuter } from './layout';
import type { FolderPane } from './layout';

const pane = (id: string, path = 'F:/projects/' + id): FolderPane => ({ kind: 'folder', id, path });
const frame = (id: string, parentId: string | null = null, depth = 0, path?: string) => ({
  pane: pane(id, path), parentId, depth,
});
const record = (frames: Parameters<typeof buildFolderColorMap>[0]) => Object.fromEntries(buildFolderColorMap(frames));

describe('workbench folder color identity', () => {
  it('uses the top-level reference ID, not path or the displayed pane position', () => {
    const a = frame('a', null, 0, 'F:/folder');
    const b = frame('b', null, 0, 'F:/folder');
    const styles = buildFolderColorMap([a, b]);
    expect(styles.get('a')!.rootId).toBe('a');
    expect(styles.get('b')!.rootId).toBe('b');
    expect(styles.get('a')!.accent).not.toBe(styles.get('b')!.accent);
    expect(record([b, a])).toEqual(record([a, b]));
    expect(record([{ ...a, pane: { ...a.pane, path: 'E:/moved' } }, b])).toEqual(record([a, b]));
  });

  it('assigns twelve distinct accents even when every root prefers the same hash bucket', () => {
    const idsByFamily = new Map<string, string[]>();
    for (let i = 0; i < 360; i++) {
      const id = 'collision-' + i;
      const family = buildFolderColorMap([frame(id)]).get(id)!.family;
      const group = idsByFamily.get(family) ?? [];
      group.push(id);
      idsByFamily.set(family, group);
    }
    const ids = [...idsByFamily.values()].find((group) => group.length >= 12)!.slice(0, 12);
    const frames = ids.map((id) => frame(id));
    const colors = [...buildFolderColorMap(frames).values()];
    expect(new Set(colors.map((color) => color.accent)).size).toBe(12);
    expect(new Set(colors.map((color) => color.family)).size).toBe(12);
    expect(record([...frames].reverse())).toEqual(record(frames));
  });

  it('keeps actual geometry edits, divider movement, exchange, reload and child collapse from changing root families', () => {
    const a = pane('A'), b = pane('B');
    const first = insertPane(createLayout(1440, 820), a, { kind: 'empty' });
    const before = insertPane(first, b, { kind: 'pane', paneId: 'A', side: 'right' });
    const firstColors = record(layoutFrames(before).panes);
    const expanded = expandChild(before, 'A', pane('history', a.path + '/history'), 'bottom');
    const divider = layoutFrames(expanded).dividers.find((d) => d.axis === 'x')!;
    const resized = resizeDivider(resizeOuter(expanded, 1600, 940), divider.id, 800, 0);
    const swapped = movePane(resized, 'A', { kind: 'pane', paneId: 'B', side: 'center' });
    expect(swapped).not.toBe(resized);
    const stored = JSON.parse(JSON.stringify(swapped)) as typeof swapped;
    const colors = record(layoutFrames(stored).panes);
    expect(colors.A).toEqual(firstColors.A);
    expect(colors.B).toEqual(firstColors.B);
    expect(colors.history!.family).toBe(firstColors.A!.family);
    expect(record(layoutFrames(removePane(swapped, 'history')).panes)).toEqual(firstColors);
  });

  it('finds the outermost parent even if child comes first and uses explicit hierarchy labels instead of color alone', () => {
    const frames = [frame('grandchild', 'child', 2), frame('other'), frame('child', 'parent', 1), frame('parent')];
    const styles = buildFolderColorMap(frames);
    const parent = styles.get('parent')!;
    const child = styles.get('child')!;
    const grandchild = styles.get('grandchild')!;
    expect([parent.rootId, child.rootId, grandchild.rootId]).toEqual(['parent', 'parent', 'parent']);
    expect([parent.family, child.family, grandchild.family]).toEqual([parent.family, parent.family, parent.family]);
    expect([parent.accent, child.accent, grandchild.accent]).toEqual([parent.accent, parent.accent, parent.accent]);
    expect(parent.depthLabel).toBe('一级分区');
    expect(child.depthLabel).toBe('1 层子目录');
    expect(grandchild.depthLabel).toBe('2 层子目录');
    expect(new Set([parent.header, child.header, grandchild.header]).size).toBe(3);
    expect(new Set([parent.border, child.border, grandchild.border]).size).toBe(3);
    expect(styles.get('other')!.family).not.toBe(parent.family);
  });

  it('gives an independent copy of a nested directory its own family even if both refer to the same path', () => {
    const frames = [frame('root', null, 0, 'F:/A'), frame('child', 'root', 1, 'F:/A/history'), frame('standalone', null, 0, 'F:/A/history')];
    const styles = buildFolderColorMap(frames);
    expect(styles.get('child')!.family).toBe(styles.get('root')!.family);
    expect(styles.get('standalone')!.family).not.toBe(styles.get('root')!.family);
  });

  it('uses restrained extra variants for a larger project, with deterministic root identity and no frame mutation', () => {
    const frames = Array.from({ length: 48 }, (_, i) => frame('root-' + i));
    const snapshot = JSON.stringify(frames);
    const colors = [...buildFolderColorMap(frames).values()];
    expect(new Set(colors.map((color) => color.family)).size).toBe(frames.length);
    expect(new Set(colors.map((color) => color.accent)).size).toBe(frames.length);
    expect(record([...frames].reverse())).toEqual(record(frames));
    expect(JSON.stringify(frames)).toBe(snapshot);
    expect(buildFolderColorMap([]).size).toBe(0);
  });

  it('keeps an uncontested preferred bucket when a non-colliding root is added', () => {
    const one = frame('original');
    const original = buildFolderColorMap([one]).get('original')!;
    const different = Array.from({ length: 40 }, (_, i) => frame('added-' + i))
      .find((f) => buildFolderColorMap([f]).get(f.pane.id)!.family !== original.family)!;
    expect(buildFolderColorMap([different, one]).get('original')).toEqual(original);
  });
});

function rgb(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
function luminance(color: number[]): number {
  const channels = color.map((n) => n / 255).map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}
function contrast(a: number[], b: number[]): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function mix(a: number[], b: number[], fraction: number): number[] {
  return a.map((n, i) => n * (1 - fraction) + b[i]! * fraction);
}

describe('folder coloring uses existing theme surfaces', () => {
  it('retains readable theme text and identifiable solid markers in the six currently shipped light/dark presets', () => {
    // Card/cardForeground pairs from ui-theme/logic/presets.ts. This deliberately
    // avoids cross-plugin runtime imports and checks the color mix used by CSS.
    const themes = [
      ['#171a21', '#e6e9ef'],
      ['#ffffff', '#0f172a'],
      ['#ffffff', '#191b23'],
      ['#191b23', '#e1e2ed'],
      ['#121629', '#e8ebff'],
      ['#131d1a', '#e4f0ec'],
    ];
    const roots = Array.from({ length: 48 }, (_, i) => frame('r' + i));
    const children = roots.flatMap((r) => [frame(r.pane.id + '-child', r.pane.id, 1), frame(r.pane.id + '-grandchild', r.pane.id + '-child', 2)]);
    for (const style of buildFolderColorMap([...roots, ...children]).values()) {
      expect(style.header).toMatch(/^color-mix\(in srgb, var\(--card\), #[0-9a-f]{6} (24|16|10)%\)$/);
      expect(style.border).toMatch(/^color-mix\(in srgb, var\(--border\), #[0-9a-f]{6} (84|68|54)%\)$/);
      const ratio = parseInt(style.header.match(/(\d+)%\)$/)![1]!, 10) / 100;
      for (const [surface, text] of themes) {
        const layer = rgb(surface!);
        const accent = rgb(style.accent);
        expect(contrast(layer, accent)).toBeGreaterThanOrEqual(3);
        expect(contrast(mix(layer, accent, ratio), rgb(text!))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
