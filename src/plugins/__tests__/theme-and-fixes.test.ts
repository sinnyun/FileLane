import { afterEach, describe, expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem } from '@shared/domain';
import {
  applyAutoLayout,
  computeD3TreeLayout,
  featureAutoLayoutPlugin,
} from '@plugins/feature-auto-layout';
import { featureFileRelationCardPlugin } from '@plugins/feature-file-relation-card';
import {
  copySelection,
  featureFlowAssistPlugin,
  pasteClipboard,
} from '@plugins/feature-flow-assist';
import {
  computeSwimlaneLayout,
  featureFolderContainerPlugin,
  getFolderContainerRevision,
} from '@plugins/feature-folder-container';
import {
  featureLineageTrackerPlugin,
  getLineageState,
} from '@plugins/feature-lineage-tracker';
import {
  THEME_STORAGE_KEY,
  getThemeController,
  uiThemePlugin,
} from '@plugins/ui-theme';

function makeItem(overrides: Partial<CanvasItem> & { id: string }): CanvasItem {
  return {
    kind: 'file',
    title: overrides.id,
    sourcePath: null,
    archiveSource: null,
    mimeType: null,
    position: { x: 0, y: 0 },
    size: { width: 160, height: 100 },
    rotation: 0,
    zIndex: 0,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {},
    ...overrides,
  };
}

let activeKernel: FrontendKernel | null = null;

afterEach(async () => {
  if (activeKernel) {
    await activeKernel.dispose();
    activeKernel = null;
  }
  window.localStorage.removeItem(THEME_STORAGE_KEY);
});

describe('ui-theme plugin and review regression fixes', () => {
  it('applies Tailwind theme tokens, switches presets, and cleans up DOM on disable', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(uiThemePlugin);
    await kernel.boot({ loadConfig: false });

    const api = getThemeController(kernel.ctx);
    expect(api).toBeDefined();
    expect(document.documentElement.dataset.theme).toBe('obsidian-dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    api?.setPreset('slate-light');
    expect(document.documentElement.dataset.theme).toBe('slate-light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('#f8fafc');

    api?.setAccentOverride('#34d399');
    api?.setRadius('lg');
    expect(document.documentElement.style.getPropertyValue('--primary')).toBe('#34d399');
    expect(document.documentElement.style.getPropertyValue('--radius')).toBe('0.75rem');

    await kernel.disablePlugin('ui-theme');
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('');
  });

  it('duplicates [child, parent] in any order while preserving parentGroupId and offsetting both', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    await kernel.boot({ loadConfig: false });

    const folder = makeItem({
      id: 'folder-1',
      kind: 'folder',
      position: { x: 100, y: 200 },
      size: { width: 300, height: 240 },
    });
    const child = makeItem({
      id: 'child-1',
      kind: 'file',
      parentGroupId: 'folder-1',
      position: { x: 140, y: 250 },
    });
    kernel.state.commitGraph({ upserts: [folder, child] });

    // Child intentionally precedes parent.
    kernel.ctx.emit('intent:duplicate-items', {
      ids: ['child-1', 'folder-1'],
      offset: { x: 50, y: 40 },
    });

    const items = Array.from(kernel.state.getState().items.values());
    const copiedFolder = items.find((i) => i.id.startsWith('folder-1~copy'));
    const copiedChild = items.find((i) => i.id.startsWith('child-1~copy'));
    expect(copiedFolder).toBeDefined();
    expect(copiedChild).toBeDefined();
    expect(copiedChild?.parentGroupId).toBe(copiedFolder?.id);
    expect(copiedFolder?.position).toEqual({ x: 150, y: 240 });
    expect(copiedChild?.position).toEqual({ x: 190, y: 290 });
  });

  it('clears lineage dimming on disable and keeps empty lineage snapshot referentially stable', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureLineageTrackerPlugin);
    await kernel.boot({ loadConfig: false });

    const a = makeItem({ id: 'a' });
    const b = makeItem({ id: 'b' });
    kernel.state.commitGraph({ upserts: [a, b] });
    kernel.state.setSelection(['a'], false);

    let lastPayload: { selectedIds: string[]; nodes: unknown[] } | null = null;
    kernel.ctx.on('lineage:changed', (payload) => {
      lastPayload = payload;
    });

    await kernel.disablePlugin('feature-lineage-tracker');
    expect(lastPayload).not.toBeNull();
    expect(lastPayload!.selectedIds).toEqual([]);
    expect(lastPayload!.nodes).toEqual([]);

    const snap1 = getLineageState(kernel.ctx);
    const snap2 = getLineageState(kernel.ctx);
    expect(snap1).toBe(snap2);
  });

  it('allows multiple distinct field-level handles between the same cards and steps repeated pastes', async () => {
    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureFlowAssistPlugin);
    kernel.registerPlugin(featureFileRelationCardPlugin);
    await kernel.boot({ loadConfig: false });

    const cardA = makeItem({
      id: 'card-a',
      position: { x: 10, y: 20 },
      metadata: { tags: 'hero', layers: 'bg' },
    });
    const cardB = makeItem({
      id: 'card-b',
      position: { x: 300, y: 20 },
      metadata: { tags: 'hero', layers: 'bg' },
    });
    kernel.state.commitGraph({ upserts: [cardA, cardB] });

    kernel.ctx.emit('intent:connect-items', {
      sourceId: 'card-a',
      targetId: 'card-b',
      kind: 'link',
      sourceHandle: 'tag-out',
      targetHandle: 'tag',
    });
    kernel.ctx.emit('intent:connect-items', {
      sourceId: 'card-a',
      targetId: 'card-b',
      kind: 'link',
      sourceHandle: 'layer-out',
      targetHandle: 'layer',
    });
    expect(kernel.state.getState().relations.size).toBe(2);

    kernel.state.setSelection(['card-a'], false);
    copySelection(kernel.ctx);
    const first = pasteClipboard(kernel.ctx);
    const second = pasteClipboard(kernel.ctx);
    expect(first?.items[0]?.position).toEqual({ x: 42, y: 52 });
    expect(second?.items[0]?.position).toEqual({ x: 74, y: 84 });
  });

  it('separates tall cards vertically in LR d3-tree layout and preserves scoped layout origin', async () => {
    const root = makeItem({ id: 'r', size: { width: 100, height: 220 } });
    const c1 = makeItem({ id: 'c1', size: { width: 100, height: 260 } });
    const c2 = makeItem({ id: 'c2', size: { width: 100, height: 260 } });
    const positions = computeD3TreeLayout(
      [root, c1, c2],
      [
        { id: 'e1', sourceId: 'r', targetId: 'c1', kind: 'link', label: null },
        { id: 'e2', sourceId: 'r', targetId: 'c2', kind: 'link', label: null },
      ],
      { direction: 'LR', nodeGap: 40, rankGap: 80 },
    );
    const p1 = positions.get('c1')!;
    const p2 = positions.get('c2')!;
    expect(Math.abs(p2.y - p1.y)).toBeGreaterThanOrEqual(260 + 40 - 0.1);

    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureAutoLayoutPlugin);
    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({
      upserts: [
        makeItem({ id: 'anchor', position: { x: 0, y: 0 } }),
        makeItem({ id: 's1', position: { x: 1000, y: 800 } }),
        makeItem({ id: 's2', position: { x: 1200, y: 900 } }),
      ],
    });
    await applyAutoLayout(kernel.ctx, { algorithm: 'grid', nodeGap: 40 }, ['s1', 's2']);
    const afterS1 = kernel.state.getState().items.get('s1')!;
    const afterS2 = kernel.state.getState().items.get('s2')!;
    expect(Math.min(afterS1.position.x, afterS2.position.x)).toBeGreaterThanOrEqual(1000);
    expect(Math.min(afterS1.position.y, afterS2.position.y)).toBeGreaterThanOrEqual(800);
  });

  it('keeps swimlane headerSize single-axis and syncs folder-container revision on undo', async () => {
    const items = new Map<string, CanvasItem>([
      ['a', makeItem({ id: 'a', size: { width: 120, height: 80 }, metadata: { stage: 'Draft' } })],
    ]);
    const horiz = computeSwimlaneLayout(items, {
      orientation: 'horizontal',
      headerSize: 32,
      padding: 16,
      minLaneSize: 80,
    });
    expect(horiz.members[0]?.position).toEqual({ x: 16, y: 48 });
    expect(horiz.lanes[0]?.size).toEqual({ width: 152, height: 144 });

    const vert = computeSwimlaneLayout(items, {
      orientation: 'vertical',
      headerSize: 32,
      padding: 16,
      minLaneSize: 80,
    });
    expect(vert.members[0]?.position).toEqual({ x: 16, y: 48 });
    expect(vert.lanes[0]?.size).toEqual({ width: 152, height: 144 });

    const kernel = new FrontendKernel();
    activeKernel = kernel;
    kernel.registerPlugin(featureFolderContainerPlugin);
    await kernel.boot({ loadConfig: false });

    kernel.state.commitGraph({
      upserts: [makeItem({ id: 'f1', kind: 'folder' })],
    });
    const beforeRev = getFolderContainerRevision(kernel.ctx);
    kernel.ctx.emit('intent:set-folder-collapse', { itemId: 'f1', collapsed: true });
    const afterCollapseRev = getFolderContainerRevision(kernel.ctx);
    expect(afterCollapseRev).toBeGreaterThan(beforeRev);

    kernel.state.undo();
    const afterUndoRev = getFolderContainerRevision(kernel.ctx);
    expect(afterUndoRev).toBeGreaterThan(afterCollapseRev);
  });
});
