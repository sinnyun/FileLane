import { createElement } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { IpcPushEnvelope } from '@shared/protocol';
import { QuickLookWindow } from '../shell/QuickLookWindow';

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: native.invoke,
  convertFileSrc: (path: string) => 'asset://localhost/' + path,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));

it('loads a design snapshot and ignores previews for the previous file', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  const item = {
    id: 'a',
    title: 'art.kra',
    sourcePath: 'C:/art.kra',
    kind: 'image',
    metadata: { mtimeMs: 42 },
    mimeType: 'application/x-filelane-design',
    loadedLod: 'lod0',
    position: { x: 0, y: 0 },
  };
  let emit!: (payload: IpcPushEnvelope) => void;
  const unsubscribe = vi.fn();
  native.listen.mockImplementation(async (_event, handler) => {
    emit = (payload) => handler({ payload });
    return unsubscribe;
  });
  const ids: string[] = [];
  native.invoke.mockImplementation(async (_command, { command, payload }) => {
    if (command === 'host:get-quicklook') return { item };
    if (command === 'thumb:request-batch') ids.push(payload.items[0].id);
    return { queued: 1 };
  });
  const view = render(createElement(QuickLookWindow));
  try {
    await waitFor(() => expect(ids).toHaveLength(1));
    act(() =>
      emit({
        event: 'quicklook:target-changed',
        payload: {
          item: { ...item, id: 'b', title: 'art.fig', sourcePath: 'C:/art.fig' },
        },
      }),
    );
    expect(ids).toHaveLength(2);
    const ready = (index: number) =>
      emit({
        event: 'thumb:batch-ready',
        payload: {
          generation: 1,
          items: [{ id: ids[index], cachePath: index + '.png', lodLevel: 'original' }],
        },
      });
    act(() => ready(0));
    expect(view.queryByRole('img')).toBeNull();
    act(() => ready(1));
    expect(view.getByRole('img').getAttribute('src')).toBe('asset://localhost/1.png');
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
  expect(unsubscribe).toHaveBeenCalledOnce();
});
