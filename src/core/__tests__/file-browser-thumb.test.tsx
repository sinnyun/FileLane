import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FileBrowserThumb } from '../file-browser/components/FileBrowserThumb';
import { FrontendKernel } from '../kernel/kernel';

afterEach(cleanup);

const item = {
  path: '/project/photo.jpg',
  name: 'photo.jpg',
  ext: 'jpg',
  isDir: false,
  category: 'image',
  mtimeMs: 1,
  cachedThumbUrls: ['/missing.jpg', '/valid.jpg'],
} as const;

it('reuses the last working candidate until it fails or the file changes', () => {
  const kernel = new FrontendKernel();
  const thumb = (mtimeMs = 1) => (
    <FileBrowserThumb bridge={kernel.bridge} item={{ ...item, mtimeMs }} />
  );
  const first = render(thumb());
  fireEvent.error(first.container.querySelector('img')!);
  fireEvent.load(first.container.querySelector('img')!);
  first.unmount();
  const second = render(thumb());
  const src = () => second.container.querySelector('img')!.getAttribute('src');
  expect(src()).toBe('/valid.jpg');
  second.rerender(thumb(2));
  expect(src()).toBe('/missing.jpg');
  second.rerender(thumb());
  expect(src()).toBe('/valid.jpg');
  fireEvent.error(second.container.querySelector('img')!);
  expect(src()).toBe('/missing.jpg');
});

it('skips a second backend request after a generated thumbnail loads', () => {
  const kernel = new FrontendKernel();
  vi.spyOn(kernel.bridge, 'toAssetUrl').mockImplementation((path) => path);
  const invoke = vi.spyOn(kernel.bridge, 'invoke').mockResolvedValue(undefined);
  const thumb = (
    <FileBrowserThumb
      ctx={kernel.ctx}
      bridge={kernel.bridge}
      item={{ ...item, cachedThumbUrls: [] }}
    />
  );
  const first = render(thumb);
  const { items } = invoke.mock.calls[0]![1] as { items: { id: string }[] };
  fireEventBatch(kernel, items[0]!.id);
  fireEvent.load(first.container.querySelector('img')!);
  first.unmount();
  const second = render(thumb);
  expect(second.container.querySelector('img')?.getAttribute('src')).toBe('/generated.jpg');
  expect(invoke).toHaveBeenCalledTimes(1);
});

function fireEventBatch(kernel: FrontendKernel, id: string) {
  act(() => {
    kernel.ctx.emit('thumb:batch-ready', {
      generation: 1,
      items: [{ id, lodLevel: 'lod1', cachePath: '/generated.jpg', assetUrl: null }],
    });
  });
}
