import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { selectionHighlight } from '@core/services/selectionHighlightPreference';
import { featureLineageTrackerPlugin, getLineageState } from '@plugins/feature-lineage-tracker';
import { ReactFlowWorkspace } from '@plugins/workspace-reactflow/components/ReactFlowWorkspace';
import { canvasSettings } from '@plugins/workspace-reactflow/settings';
import type { CanvasItem, CanvasRelation } from '@shared/domain';

const item = (id: string, x: number): CanvasItem => ({
  id, title: id + '.png', kind: 'image', sourcePath: 'C:/test/' + id + '.png',
  archiveSource: null, mimeType: 'image/png', position: { x, y: 40 },
  size: { width: 180, height: 130 }, rotation: 0, zIndex: 1,
  parentGroupId: null, displayUrl: null, loadedLod: 'lod0', metadata: {},
});
const edge = (id: string, sourceId: string, targetId: string): CanvasRelation =>
  ({ id, sourceId, targetId, kind: 'link', label: null });

afterEach(() => {
  cleanup();
  selectionHighlight.change(true);
  localStorage.removeItem('filelane.canvas.selectionHighlight');
});

describe('selection emphasis preference', () => {
  it.each([[false, 1], [true, 1], [false, .1], [true, .1]] as const)('restores or clears highlight without changing selection and data (edges=%s zoom=%s)', async (connected, zoom) => {
    selectionHighlight.change(true);
    const kernel = new FrontendKernel();
    kernel.registerPlugin(featureLineageTrackerPlugin);
    await kernel.boot({ loadConfig: false });
    try {
      kernel.state.commitGraph({
        upserts: [item('a', 20), item('b', 250), item('c', 480), item('d', 710)],
        ...(connected ? { relations: new Map([['r1', edge('r1', 'a', 'b')], ['r2', edge('r2', 'c', 'd')]]) } : {}),
      });
      kernel.state.setViewport({ ...kernel.state.getState().viewport, zoom });
      const view = render(<ReactFlowWorkspace ctx={kernel.ctx}/>);
      const toggle = view.getByTestId('toggle-selection-highlight');
      const stage = view.container.querySelector('.fl-rf-stage')!;
      const select = (id: string) => act(() => kernel.state.setSelection([id]));
      const data = kernel.state.getState();
      const before = { items: data.items, relations: data.relations, viewport: data.viewport, extensions: data.extensions };
      select('a');
      await waitFor(() => expect(stage.hasAttribute('data-isolated-lineage')).toBe(!connected));
      expect(getLineageState(kernel.ctx).active).toBe(true);
      expect(toggle.getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-pressed')).toBe('false');
      expect(localStorage.getItem('filelane.canvas.selectionHighlight')).toBe('false');
      expect(getLineageState(kernel.ctx).active).toBe(false);
      expect(stage.hasAttribute('data-isolated-lineage')).toBe(false);
      expect(view.queryByTestId('lineage-overlay')).toBeNull();
      expect([...kernel.state.getState().selection]).toEqual(['a']);

      select('b');
      expect(getLineageState(kernel.ctx).active).toBe(false);
      expect(stage.hasAttribute('data-isolated-lineage')).toBe(false);
      expect([...kernel.state.getState().selection]).toEqual(['b']);
      // Both the setting page and visible button operate on the same preference.
      const settings = canvasSettings(kernel.ctx);
      const field = settings.fields.find(f => f.label === '选中高亮')!;
      expect(field).toBe(selectionHighlight);
      act(() => selectionHighlight.change(true));
      expect(toggle.getAttribute('aria-pressed')).toBe('true');
      expect(localStorage.getItem('filelane.canvas.selectionHighlight')).toBe('true');
      expect(getLineageState(kernel.ctx).selectedIds).toEqual(['b']);
      if (connected) {
        expect(getLineageState(kernel.ctx).nodeRoles.get('a')).toBe('source');
        expect(getLineageState(kernel.ctx).nodeRoles.get('c')).toBe('dimmed');
      } else {
        expect(stage.hasAttribute('data-isolated-lineage')).toBe(true);
      }
      expect([...kernel.state.getState().selection]).toEqual(['b']);
      const after = kernel.state.getState();
      expect(after.items).toBe(before.items);
      expect(after.relations).toBe(before.relations);
      expect(after.viewport).toEqual(before.viewport);
      expect(after.extensions).toEqual(before.extensions);
      view.unmount();
    } finally {
      kernel.dispose();
    }
  });
});