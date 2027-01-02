import { IPC_COMMANDS } from '@shared/protocol';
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

it('skips a second backend request after a generated thumbnail loads', async () => {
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
  await act(async () => {});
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

it('same-path OS edit with unchanged size/mtime refreshes only that file and rejects late results', async () => {
  const kernel = new FrontendKernel();
  const reqs: Array<{ id: string; sourcePath: string | null }> = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_REQUEST_BATCH, req => {
    reqs.push(...req.items);
    return { queued: req.items.length };
  });
  const a = {...item, path:'D:/files/live.png', size:8, cachedThumbUrls:[]};
  const b = {...a, path:'D:/files/other.png'};
  const card = (x: typeof a) => <FileBrowserThumb ctx={kernel.ctx} bridge={kernel.bridge} item={x}/>;
  const view = render(<>{card(a)}{card(b)}</>);
  await act(async () => {});
  const first = reqs.find(q => q.sourcePath === a.path)!;
  const second = reqs.find(q => q.sourcePath === b.path)!;
  const ready = (id:string, cacheVersion:string) => act(() => {
    kernel.ctx.emit('thumb:batch-ready', {generation:1, items:[{id,lodLevel:'lod1',cachePath:'/cache/preview.png',assetUrl:null,mtimeMs:1,cacheVersion}]});
  });
  ready(first.id,'initial');
  ready(second.id,'other');
  for (const img of view.container.querySelectorAll('img')) fireEvent.load(img);
  view.rerender(<>{card({...a})}{card({...b})}</>);
  expect(reqs).toHaveLength(2);
  act(() => kernel.ctx.emit('fs:items-changed',{
    rootPath:'D:/files',rescanRequired:false,changes:[{kind:'modified',path:'d:/FILES/live.png',entry:null}],
  }));
  await act(async () => {});
  expect(reqs).toHaveLength(3);
  expect(reqs[2]!.sourcePath).toBe(a.path);
  ready(first.id,'obsolete');
  ready(reqs[2]!.id,'replacement');
  expect([...view.container.querySelectorAll('img')].map(img=>img.getAttribute('src')))
    .toEqual(['/cache/preview.png?v=replacement','/cache/preview.png?v=other']);
  view.unmount();
  kernel.dispose();
});

it('delivers 160 visible files and a duplicate in two native calls, not one request or listener per card', async () => {
  const kernel = new FrontendKernel();
  const calls: Array<Array<{id: string; sourcePath: string | null}>> = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_REQUEST_BATCH, req => {
    calls.push(req.items);
    return {queued: req.items.length};
  });
  const shapes = Array.from({length: 161}, (_, i) => ({
    ...item, path: '/fixtures/' + (i % 160) + '.jpg', cachedThumbUrls: [],
  }));
  const on = vi.spyOn(kernel.ctx, 'on');
  const view = render(<>{shapes.map((x, i) => <FileBrowserThumb key={i} ctx={kernel.ctx} bridge={kernel.bridge} item={x}/>)}</>);
  await act(async () => {});
  expect(calls.map(a => a.length)).toEqual([128, 32]);
  expect(on.mock.calls.filter(([name]) => name === 'thumb:batch-ready')).toHaveLength(1);
  act(() => kernel.ctx.emit('thumb:batch-ready', {generation: 1, items: calls.flat().map(x => ({
    id:x.id, lodLevel:'lod1' as const, cachePath:'/cache/' + x.id, assetUrl:null,
  }))}));
  expect(view.container.querySelectorAll('img')).toHaveLength(161);
  view.unmount(); kernel.dispose();
});

it('unmounted cards do not submit their pending native work', async () => {
  const kernel = new FrontendKernel();
  const invoke = vi.spyOn(kernel.bridge, 'invoke');
  const view = render(<FileBrowserThumb ctx={kernel.ctx} bridge={kernel.bridge} item={{...item, path:'/fixtures/gone.jpg', cachedThumbUrls:[]}}/>);
  view.unmount();
  await act(async () => {});
  expect(invoke.mock.calls.filter(([name]) => name === IPC_COMMANDS.THUMB_REQUEST_BATCH)).toHaveLength(0);
  kernel.dispose();
});

it('a root-only rescan refreshes an unmounted warm card without waking a sibling-root card', async () => {
  const kernel = new FrontendKernel();
  const requests: Array<{id:string; sourcePath:string|null}> = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_REQUEST_BATCH, ({items}) => {
    requests.push(...items); return {queued:items.length};
  });
  const a='D:/watch-overflow/a/x.jpg', b='D:/watch-overflow/ab/y.jpg';
  const card = (path:string) => <FileBrowserThumb key={path} ctx={kernel.ctx} bridge={kernel.bridge} item={{...item,path,cachedThumbUrls:[]}}/>;
  const view = render(<>{card(a)}{card(b)}</>);
  try {
    await act(async () => {}); expect(requests).toHaveLength(2);
    for (const {id} of requests) fireEventBatch(kernel, id);
    for (const img of view.container.querySelectorAll('img')) fireEvent.load(img);
    view.rerender(<>{card(b)}</>);
    act(() => kernel.ctx.emit('fs:items-changed',{rootPath:'D:/WATCH-overflow/A/', changes:[], rescanRequired:true}));
    view.rerender(<>{card(a)}{card(b)}</>); await act(async () => {});
    expect(requests.map(r=>r.sourcePath)).toEqual([a,b,a]);
  } finally { view.unmount(); kernel.dispose(); }
});
