import type { Context } from 'cordis';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BottomLineageOverlay } from '../feature-lineage-tracker/components/BottomLineageOverlay';
import {
  createLineagePanelApi,
  disposeLineagePanelApi,
} from '../feature-lineage-tracker/logic/panelStore';

vi.mock('../feature-lineage-tracker/components/BottomLineagePanel', () => ({
  BottomLineagePanel: ({
    selectedIds,
    items,
  }: {
    selectedIds: string[];
    items: Map<string, unknown>;
  }) => (
    <div data-testid="drawer">
      {selectedIds.join(',')}:{items.size}
    </div>
  ),
}));

afterEach(cleanup);

it('a closed relationship drawer never reads the graph and on reopening uses the latest snapshot', () => {
  const selection = (id: string) => ({
    items: new Map([[id, { id }]]),
    relations: new Map(),
    selection: new Set([id]),
    rootPath: 'fixture',
  });
  let graph = selection('first');
  const listeners = new Set<() => void>();
  const read = vi.fn(() => graph);
  const ctx = {
    get: () => undefined,
    canvasState: {
      getNonViewportState: read,
      subscribeNonViewport: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  } as unknown as Context;
  const api = createLineagePanelApi(ctx);
  const view = render(<BottomLineageOverlay ctx={ctx} />);
  expect(read).not.toHaveBeenCalled();
  expect(listeners.size).toBe(0);
  act(() => api.setOpen(true));
  expect(listeners.size).toBe(1);
  expect(view.getByTestId('drawer').textContent).toBe('first:1');
  act(() => api.setOpen(false));
  expect(listeners.size).toBe(0);
  expect(document.documentElement.style.getPropertyValue('--fl-bottom-panel-inset')).toBe('0px');
  graph = selection('latest');
  read.mockClear();
  expect(view.queryByTestId('drawer')).toBeNull();
  expect(read).not.toHaveBeenCalled();
  act(() => api.setOpen(true));
  expect(view.getByTestId('drawer').textContent).toBe('latest:1');
  act(() => api.setHeight(350));
  expect(document.documentElement.style.getPropertyValue('--fl-bottom-panel-inset')).toBe('350px');
  view.unmount();
  expect(listeners.size).toBe(0);
  disposeLineagePanelApi(ctx);
});
