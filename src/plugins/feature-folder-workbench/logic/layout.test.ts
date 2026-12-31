import { describe, expect, it } from 'vitest';
import {
  createLayout,
  decodeLayout,
  expandChild,
  insertPane,
  layoutFrames,
  MIN_PANE_HEIGHT,
  MIN_PANE_WIDTH,
  TOP_LEVEL_GAP,
  movePane,
  previewDrop,
  removePane,
  resizeDivider,
  resizeOuter,
  setPaneView,
} from './layout';
import type { FolderPane, Rect, WorkbenchLayout, WorkbenchTree } from './layout';
import {rootRect,splitRects,splitGap} from './layoutModel';

const pane = (id: string, path = 'F:\\projects\\' + id): FolderPane => ({
  kind: 'folder',
  id,
  path,
});
const a = pane('A');
const b = pane('B');
const c = pane('C', 'E:\\old-project\\assets');
const bounds = (layout: WorkbenchLayout, id: string) => {
  const frame = layoutFrames(layout).panes.find((f) => f.pane.id === id);
  if (!frame) throw new Error('Missing frame: ' + id);
  return frame;
};
const first = (width = 960, height = 640) =>
  insertPane(createLayout(width, height), a, { kind: 'empty' });
const two = () => insertPane(first(), b, { kind: 'pane', paneId: 'A', side: 'right' });
const area = (rect: Rect) => rect.width * rect.height;
function partition(layout: WorkbenchLayout) {
  const { panes,dividers } = layoutFrames(layout);
  expect(decodeLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  if (!layout.root) {
    expect(panes).toEqual([]);
    return;
  }
  const gapArea=dividers.reduce((sum,d)=>sum+d.gap*(d.axis==='x'?d.rect.height:d.rect.width),0);
  // Add legitimate unused tails of shorter rows/columns (never overlap a grid).
  function tails(tree: WorkbenchTree, rect: Rect): number {
    if(tree.kind==='folder' && tree.nested) return tails(tree.nested,rect);
    if(tree.kind!=='split') return 0;
    const [a,b]=splitRects(rect,tree);
    const gutter=splitGap(tree)*(tree.axis==='x'?rect.height:rect.width);
    return area(rect)-area(a)-area(b)-gutter+tails(tree.first,a)+tails(tree.second,b);
  }
  expect(panes.reduce((s, p) => s + area(p.rect), 0)+gapArea+tails(layout.root,rootRect(layout))).toBeCloseTo(layout.width * layout.height, 4);
  for (let i = 0; i < panes.length; i++) {
    const r = panes[i]!.rect;
    expect(r.x >= 0 && r.y >= 0).toBe(true);
    expect(r.width).toBeGreaterThanOrEqual(MIN_PANE_WIDTH - 1e-6);
    expect(r.height).toBeGreaterThanOrEqual(MIN_PANE_HEIGHT - 1e-6);
    expect(r.x + r.width).toBeLessThanOrEqual(layout.width + 1e-6);
    expect(r.y + r.height).toBeLessThanOrEqual(layout.height + 1e-6);
    for (let j = i + 1; j < panes.length; j++) {
      const s = panes[j]!.rect;
      const overlapX = Math.min(r.x + r.width, s.x + s.width) - Math.max(r.x, s.x);
      const overlapY = Math.min(r.y + r.height, s.y + s.height) - Math.max(r.y, s.y);
      expect(overlapX <= 1e-6 || overlapY <= 1e-6).toBe(true);
    }
  }
}

describe('workbench immutable split layout', () => {
  it('starts empty and anchors the first folder to world origin', () => {
    const empty = createLayout();
    const one = first();
    expect(empty.root).toBeNull();
    expect(bounds(one, 'A').rect).toEqual({ x: 0, y: 0, width: 960, height: 640 });
    partition(one);
  });
  it('inserts at each side, and previews a new center drop via the longer axis', () => {
    for (const side of ['left', 'right', 'top', 'bottom', 'center'] as const) {
      const one = first();
      const next = previewDrop(one, b, { kind: 'pane', paneId: 'A', side });
      const av = bounds(next, 'A').rect;
      const bv = bounds(next, 'B').rect;
      if (side === 'left') expect(bv.x + bv.width + TOP_LEVEL_GAP).toBe(av.x);
      else if (side === 'top') expect(bv.y + bv.height + TOP_LEVEL_GAP).toBe(av.y);
      else if (side === 'bottom') expect(av.y + av.height + TOP_LEVEL_GAP).toBe(bv.y);
      else expect(av.x + av.width + TOP_LEVEL_GAP).toBe(bv.x);
      expect(bounds(one, 'A').rect).toEqual({ x: 0, y: 0, width: 960, height: 640 });
      expect(layoutFrames(one).panes.map((f) => f.pane.id)).toEqual(['A']);
      expect(previewDrop(one, b, { kind: 'pane', paneId: 'A', side })).toEqual(next);
      partition(next);
    }
  });
  it('splits only the targeted local branch, preserving far pane geometry and path', () => {
    const before = two();
    const next = insertPane(before, c, { kind: 'pane', paneId: 'A', side: 'bottom' });
    expect(bounds(next, 'B')).toEqual(bounds(before, 'B'));
    expect(bounds(next, 'C').pane.path).toBe(c.path);
    expect(bounds(next, 'A').rect.height + bounds(next, 'C').rect.height + TOP_LEVEL_GAP).toBe(
      bounds(before, 'A').rect.height,
    );
    partition(next);
  });
  it('expands right and bottom without shrinking or moving existing panes', () => {
    const prev = two();
    const right = insertPane(prev, c, { kind: 'outer', side: 'right' });
    const down = insertPane(right, pane('D'), { kind: 'outer', side: 'bottom' });
    expect(right.width).toBeGreaterThan(prev.width);
    expect(right.height).toBe(prev.height);
    expect(down.height).toBeGreaterThan(right.height);
    expect(down.width).toBe(right.width);
    for (const id of ['A', 'B']) expect(bounds(prev, id)).toEqual(bounds(right, id));
    for (const id of ['A', 'B', 'C']) expect(bounds(right, id)).toEqual(bounds(down, id));
    partition(down);
  });
  it('grows only along the constrained split path when target is too narrow', () => {
    const prev = insertPane(first(480, 360), b, { kind: 'pane', paneId: 'A', side: 'right' });
    const next = insertPane(prev, c, { kind: 'pane', paneId: 'A', side: 'right' });
    expect(next.width - prev.width).toBe(MIN_PANE_WIDTH + TOP_LEVEL_GAP);
    expect(bounds(next, 'B').rect).toEqual({
      ...bounds(prev, 'B').rect,
      x: bounds(prev, 'B').rect.x + MIN_PANE_WIDTH + TOP_LEVEL_GAP,
    });
    expect(bounds(next, 'A').rect.x).toBe(0);
    partition(next);
  });
  it('moves or swaps whole references, preserves center-swap geometry, and fills a removed slot locally', () => {
    const before = insertPane(two(), c, { kind: 'pane', paneId: 'A', side: 'bottom' });
    const swapped = movePane(before, 'B', { kind: 'pane', paneId: 'C', side: 'center' });
    expect(bounds(swapped, 'C').rect).toEqual(bounds(before, 'B').rect);
    expect(bounds(swapped, 'B').rect).toEqual(bounds(before, 'C').rect);
    expect(bounds(swapped, 'A')).toEqual(bounds(before, 'A'));
    expect(bounds(swapped, 'C').pane.path).toBe(c.path);
    const moved = movePane(swapped, 'B', { kind: 'pane', paneId: 'C', side: 'bottom' });
    expect(bounds(moved, 'A').rect).toEqual({ x: 0, y: 0, width: (960-TOP_LEVEL_GAP)/2, height: 640 });
    const removed = removePane(before, 'C');
    expect(bounds(removed, 'B')).toEqual(bounds(before, 'B'));
    expect(bounds(removed, 'A').rect).toEqual({ x: 0, y: 0, width: (960-TOP_LEVEL_GAP)/2, height: 640 });
    expect(removePane(first(), 'A').root).toBeNull();
    partition(swapped);
    partition(moved);
    partition(removed);
  });
  it('clamps divider and outer resize to usable subtree minima', () => {
    const prev = two();
    const divider = layoutFrames(prev).dividers[0]!;
    const left = resizeDivider(prev, divider.id, -100);
    expect(bounds(left, 'A').rect.width).toBe(MIN_PANE_WIDTH);
    const right = resizeDivider(left, divider.id, 2000);
    expect(bounds(right, 'B').rect.width).toBe(MIN_PANE_WIDTH);
    const tiny = resizeOuter(right, 10, 20);
    expect(tiny.width).toBe(MIN_PANE_WIDTH * 2 + TOP_LEVEL_GAP);
    expect(tiny.height).toBe(MIN_PANE_HEIGHT);
    expect(bounds(tiny, 'A').rect.x).toBe(0);
    expect(bounds(tiny, 'B').rect.x).toBe(MIN_PANE_WIDTH + TOP_LEVEL_GAP);
    partition(left);
    partition(right);
    partition(tiny);
  });
  it('snaps near another parallel divider in world units, unless snapping is disabled', () => {
    const base = insertPane(first(), b, { kind: 'pane', paneId: 'A', side: 'bottom' });
    const top = insertPane(base, c, { kind: 'pane', paneId: 'A', side: 'right' });
    const both = insertPane(top, pane('D'), { kind: 'pane', paneId: 'B', side: 'right' });
    const xs = layoutFrames(both).dividers.filter((d) => d.axis === 'x');
    const topDivider = xs.find((d) => d.rect.y === 0)!;
    const bottomDivider = xs.find((d) => d.rect.y > 0)!;
    const shifted = resizeDivider(both, topDivider.id, 500, 0);
    expect(layoutFrames(shifted).dividers.find((d) => d.id === topDivider.id)!.position).toBe(500);
    const snapped = resizeDivider(shifted, bottomDivider.id, 506);
    expect(layoutFrames(snapped).dividers.find((d) => d.id === bottomDivider.id)!.position).toBe(
      500,
    );
    partition(snapped);
  });
  it('leaves original layout unchanged on invalid commands and cancelled previews', () => {
    const prev = two();
    expect(insertPane(prev, a, { kind: 'outer', side: 'right' })).toBe(prev);
    expect(movePane(prev, 'A', { kind: 'pane', paneId: 'A', side: 'center' })).toBe(prev);
    expect(removePane(prev, 'absent')).toBe(prev);
    expect(resizeOuter(prev, Number.NaN, 0)).toBe(prev);
    expect(resizeDivider(prev, 'absent', 100)).toBe(prev);
    const preview = previewDrop(prev, c, { kind: 'outer', side: 'right' });
    expect(preview).not.toBe(prev);
    expect(layoutFrames(prev).panes).toHaveLength(2);
    partition(prev);
  });
});

describe('nested workbench children', () => {
  const history = pane('history', 'F:\\projects\\A\\历史版本');
  const backup = pane('backup', 'F:\\projects\\A\\修改备份');
  const older = pane('older', 'F:\\projects\\A\\历史版本\\2025');
  it('moves siblings as groups and confines deeper drags to their own parent', () => {
    const pair = expandChild(expandChild(two(), 'A', history, 'right'), 'A', backup, 'right');
    const swapped = movePane(pair, history.id, {kind:'pane',paneId:backup.id,side:'center'});
    expect(bounds(swapped,history.id).rect).toEqual(bounds(pair,backup.id).rect);
    const deep = expandChild(swapped,history.id,older,'right');
    expect(movePane(deep,older.id,{kind:'pane',paneId:backup.id,side:'left'})).toBe(deep);
    expect(movePane(deep,history.id,{kind:'outer',side:'bottom'})).toBe(deep);
    const moved = movePane(deep,history.id,{kind:'pane',paneId:backup.id,side:'bottom'});
    expect(bounds(moved,history.id).rect.y).toBeGreaterThan(bounds(moved,backup.id).rect.y);
    expect(bounds(moved,older.id).parentId).toBe(history.id);
    partition(moved);
    const flipped = movePane(moved,older.id,{kind:'pane',paneId:history.id,side:'left'});
    expect(bounds(flipped,older.id).rect.x).toBeLessThan(bounds(flipped,history.id).rect.x);
    partition(flipped);
  });
  it('keeps parent, two siblings, a grandchild and unrelated section visible with actual parentage', () => {
    const before = two();
    const one = expandChild(before, 'A', history, 'bottom');
    const siblings = expandChild(one, 'A', backup, 'right');
    const nested = expandChild(siblings, 'history', older, 'bottom');
    expect(layoutFrames(nested).panes.map((f) => [f.pane.id, f.parentId, f.depth])).toEqual([
      ['A', null, 0],
      ['history', 'A', 1],
      ['older', 'history', 2],
      ['backup', 'A', 1],
      ['B', null, 0],
    ]);
    const body=bounds(before,'A').rect;
    expect(bounds(siblings,'A').rect).toEqual(body);
    expect(bounds(one,'history').rect).toEqual(bounds(siblings,'history').rect);
    expect(siblings.width-one.width).toBe(320);
    const previousNeighbor=bounds(one,'B').rect;
    expect(bounds(siblings,'B').rect).toEqual({...previousNeighbor,x:previousNeighbor.x+320});
    const h=bounds(siblings,'history').rect, backupRect=bounds(siblings,'backup').rect;
    expect(backupRect.width).toBe(320);
    expect(h.x+h.width).toBe(backupRect.x);
    expect(bounds(nested, 'history').groupRect.height).toBeGreaterThan(
      bounds(nested, 'history').rect.height,
    );
    expect(bounds(nested, 'A').groupRect.x).toBe(0);
    partition(nested);
  });
  it('keeps parent and neighbor grids at their previous sizes even when the child strip could be divided', () => {
    const before=insertPane(first(1000,640),b,{kind:'pane',paneId:'A',side:'right'});
    const one=expandChild(before,'A',history,'bottom');
    const siblings=expandChild(one,'A',backup,'right');
    expect(siblings.width).toBe(one.width+320);
    expect(siblings.height).toBe(one.height);
    expect(bounds(siblings,'A').rect).toEqual(bounds(one,'A').rect);
    expect(bounds(siblings,'B').rect).toEqual({...bounds(one,'B').rect,x:bounds(one,'B').rect.x+320});
    const h=bounds(siblings,'history').rect, child=bounds(siblings,'backup').rect;
    expect(h.x+h.width).toBe(child.x);
    partition(siblings);
  });
  it('does not duplicate nested paths, does allow an independent top-level reference, and never invents hierarchy', () => {
    const one = expandChild(two(), 'A', history);
    expect(expandChild(one, 'A', pane('dup', 'f:/PROJECTS/a/历史版本'))).toBe(one);
    expect(expandChild(one, 'A', pane('foreign', 'E:/other'))).toBe(one);
    const independent = insertPane(one, pane('reference', history.path), {
      kind: 'outer',
      side: 'right',
    });
    const collapsed = removePane(independent, history.id);
    expect(bounds(collapsed, 'reference').pane.path).toBe(history.path);
    expect(bounds(collapsed, 'reference').parentId).toBeNull();
    partition(independent);
    partition(collapsed);
  });
  it('remembers the last nesting direction/ratio, preserves peer panes, and swaps the entire child group', () => {
    const one = expandChild(two(), 'A', history, 'bottom');
    const divider = layoutFrames(one).dividers.find((d) => d.axis === 'y')!;
    const adjusted = resizeDivider(one, divider.id, 410, 0);
    const closed = removePane(adjusted, history.id);
    expect(bounds(closed, 'A').rect).toEqual(bounds(adjusted, 'A').rect);
    expect(bounds(closed, 'B')).toEqual(bounds(adjusted, 'B'));
    const reopened = expandChild(closed, 'A', history);
    expect(bounds(reopened, history.id).rect).toEqual(bounds(adjusted, history.id).rect);
    const swapped = movePane(reopened, 'A', { kind: 'pane', paneId: 'B', side: 'center' });
    expect(bounds(swapped, 'A').groupRect).toEqual(bounds(reopened, 'B').groupRect);
    expect(bounds(swapped, history.id).parentId).toBe('A');
    partition(swapped);
  });
  it('preserves the other sibling when collapsing one nested branch', () => {
    const one = expandChild(two(), 'A', history, 'bottom');
    const pair = expandChild(one, 'A', backup, 'right');
    const collapsed = removePane(pair, history.id);
    expect(bounds(collapsed, backup.id).parentId).toBe('A');
    expect(bounds(collapsed, 'A').rect).toEqual(bounds(pair, 'A').rect);
    const peer=bounds(pair,'B').rect;
    expect(bounds(collapsed,'B').rect.width).toBe(peer.width);
    expect(bounds(collapsed,'B').rect.x).toBe(bounds(collapsed,'A').groupRect.width+TOP_LEVEL_GAP);
    partition(collapsed);
  });
  it('grows a cramped nested folder without pushing the parent into a faraway pane', () => {
    const prev = insertPane(first(480, 360), b, { kind: 'pane', paneId: 'A', side: 'right' });
    const next = expandChild(prev, 'A', history, 'right');
    expect(bounds(next, 'A').rect.x + bounds(next, 'A').rect.width).toBe(
      bounds(next, history.id).rect.x,
    );
    expect(bounds(next, 'B').rect.width).toBe(bounds(prev, 'B').rect.width);
    expect(bounds(next, 'B').rect.x).toBe(bounds(prev, 'B').rect.x + 320);
    partition(next);
  });
});

describe('serialization and view state', () => {
  it('roundtrips project-local geometry and scroll/view settings without scanning the file system', () => {
    const shared = pane('shared', 'Z:/currently-offline/project/files');
    const left = insertPane(first(), shared, { kind: 'outer', side: 'right' });
    const right = insertPane(createLayout(800, 500), shared, { kind: 'empty' });
    const updated = setPaneView(left, shared.id, {
      scrollTop: 450,
      viewMode: 'grid',
      thumbnailSize: 92,
    });
    expect(bounds(updated, shared.id).pane.view).toEqual({
      scrollTop: 450,
      viewMode: 'grid',
      thumbnailSize: 92,
    });
    expect(bounds(left, shared.id).pane.view).toBeUndefined();
    expect(bounds(right, shared.id).pane.view).toBeUndefined();
    expect(bounds(updated, shared.id).rect).toEqual(bounds(left, shared.id).rect);
    partition(updated);
    partition(right);
  });
  it('rejects unsupported versions, cycles, body misuse, duplicate IDs, invalid links and impossible extents', () => {
    const malformed = [
      null,
      {},
      { ...first(), version: 2 },
      { ...first(), width: Infinity },
      { ...first(), height: -1 },
      { ...first(), root: { kind: 'body' } },
      { ...first(), root: { kind: 'split', id: 's', axis: 'x', cut: 900, first: a, second: b } },
      { ...first(), root: { kind: 'split', id: 's', axis: 'x', cut: 480, first: a, second: a } },
      { ...first(), root: { ...a, view: { scrollTop: -1 } } },
      {
        ...first(),
        root: {
          ...a,
          nested: {
            kind: 'split',
            id: 's',
            axis: 'x',
            cut: 480,
            first: { kind: 'body' },
            second: b,
          },
        },
      },
      {
        ...first(),
        root: {
          ...a,
          nested: {
            kind: 'split',
            id: 's',
            axis: 'x',
            cut: 480,
            first: { kind: 'body' },
            second: { kind: 'body' },
          },
        },
      },
    ];
    const cyclic: Record<string, unknown> = { ...a };
    cyclic.nested = cyclic;
    malformed.push({ ...first(), root: cyclic } as never);
    for (const bad of malformed) expect(decodeLayout(bad)).toBeNull();
  });
  it('keeps exact original reference on invalid geometry/view mutations', () => {
    const prev = two();
    expect(setPaneView(prev, 'A', { scrollTop: -1 })).toBe(prev);
    expect(setPaneView(prev, 'absent', { scrollTop: 10 })).toBe(prev);
    expect(resizeOuter(prev, Infinity, 500)).toBe(prev);
    expect(resizeDivider(prev, 'split:B', Infinity)).toBe(prev);
    expect(insertPane(prev, { ...c, path: '' }, { kind: 'outer', side: 'right' })).toBe(prev);
  });
});

describe('deterministic mixed-edit stress', () => {
  it('serializes a sequence of local insertion, resize, nested and removal without unintended gaps/overlap', () => {
    let seed = 0x3f4a828b;
    function pick(n: number): number {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    }
    let current = first();
    for (let i = 0; i < 120; i++) {
      const frames = layoutFrames(current);
      const roots = frames.panes.filter((p) => p.parentId === null);
      const id = 'n' + i;
      if (!current.root) {
        current = insertPane(current, pane(id), { kind: 'empty' });
      } else {
        const target = roots[pick(roots.length)]!;
        switch (pick(9)) {
          case 0:
            current = insertPane(current, pane(id), {
              kind: 'pane',
              paneId: target.pane.id,
              side: ['left', 'right', 'top', 'bottom'][pick(4)] as
                'left' | 'right' | 'top' | 'bottom',
            });
            break;
          case 1:
            current = insertPane(current, pane(id), {
              kind: 'outer',
              side: pick(2) ? 'right' : 'bottom',
            });
            break;
          case 2:
            current = expandChild(current, target.pane.id, pane(id, target.pane.path + '/' + id));
            break;
          case 3:
            current = movePane(current, target.pane.id, {
              kind: 'pane',
              paneId: roots[pick(roots.length)]!.pane.id,
              side: 'center',
            });
            break;
          case 4:
            current = removePane(current, frames.panes[pick(frames.panes.length)]!.pane.id);
            break;
          case 5:
            current = resizeOuter(current, pick(2500), pick(1800));
            break;
          case 6: {
            const dv = frames.dividers[pick(Math.max(1, frames.dividers.length))];
            if (dv) current = resizeDivider(current, dv.id, pick(2000));
            break;
          }
          case 7:
            current = movePane(current, target.pane.id, {
              kind: 'pane',
              paneId: roots[pick(roots.length)]!.pane.id,
              side: 'top',
            });
            break;
          case 8:
            current = setPaneView(current, target.pane.id, { scrollTop: pick(300) });
            break;
        }
      }
      partition(current);
    }
  });
  it('never emits a split depth that its own persistence reader would reject', () => {
    let current = first();
    for (let i = 0; i < 100; i++) {
      current = insertPane(current, pane('large' + i), { kind: 'outer', side: 'right' });
    }
    expect(layoutFrames(current).panes.length).toBeLessThan(101);
    expect(layoutFrames(current).panes.length).toBeGreaterThan(75);
    expect(decodeLayout(JSON.parse(JSON.stringify(current)))).toEqual(current);
  });
  it('rejects persisted duplicate nested paths even if their IDs differ', () => {
    const aChild = pane('one', 'F:/projects/A/child');
    const duplicate = pane('two', 'f:/PROJECTS/a/child');
    const malformed = {
      ...first(),
      root: {
        ...a,
        nested: {
          kind: 'split',
          id: 's1',
          axis: 'y',
          cut: 320,
          first: { kind: 'body' },
          second: {
            kind: 'split',
            id: 's2',
            axis: 'x',
            cut: 480,
            first: aChild,
            second: duplicate,
          },
        },
      },
    };
    expect(decodeLayout(malformed)).toBeNull();
  });
});
