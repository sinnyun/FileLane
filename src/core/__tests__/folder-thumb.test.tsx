import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { FileBrowserThumb } from '../file-browser/components/FileBrowserThumb';
import { FolderThumb, FolderThumbCollage } from '../file-browser/components/FolderThumb';
import {
  clearFolderPreviewCache,
  invalidateFolderPreviewForChanges,
  loadFolderPreviewEntries,
  subscribeFolderPreviewInvalidation,
} from '../file-browser/logic/folderThumbPreview';
import { FrontendKernel } from '../kernel/kernel';

function entry(
  name: string,
  path: string,
  kind: IndexedEntrySummary['kind'],
  mtimeMs = 1,
  mimeType: string | null = null,
): IndexedEntrySummary {
  return {
    id: `id:${path}`,
    name,
    path,
    kind,
    size: kind === 'folder' ? 0 : 128,
    mtimeMs,
    mimeType,
  };
}

beforeEach(() => {
  clearFolderPreviewCache();
});

afterEach(() => {
  cleanup();
  clearFolderPreviewCache();
  vi.restoreAllMocks();
});

describe('loadFolderPreviewEntries', () => {
  it('discovers up to 4 images shallow-first across subfolders and caches the result', async () => {
    const tree: Record<string, IndexedEntrySummary[]> = {
      '/root': [
        entry('sub1', '/root/sub1', 'folder'),
        entry('sub2', '/root/sub2', 'folder'),
        entry('notes.txt', '/root/notes.txt', 'file'),
        entry('a.png', '/root/a.png', 'image', 10, 'image/png'),
      ],
      '/root/sub1': [
        entry('b.jpg', '/root/sub1/b.jpg', 'image', 11, 'image/jpeg'),
        entry('deep', '/root/sub1/deep', 'folder'),
      ],
      '/root/sub2': [
        entry('c.webp', '/root/sub2/c.webp', 'image', 12, 'image/webp'),
        entry('d.png', '/root/sub2/d.png', 'image', 13, 'image/png'),
        entry('e.png', '/root/sub2/e.png', 'image', 14, 'image/png'),
      ],
    };
    const fetcher = vi.fn(async (dir: string) => {
      const entries = tree[dir] ?? [];
      return { entries, totalCount: entries.length };
    });

    const first = await loadFolderPreviewEntries('/root', fetcher);
    expect(first.map((e) => e.name)).toEqual(['a.png', 'b.jpg', 'c.webp', 'd.png']);
    expect(fetcher).toHaveBeenCalledTimes(3);

    // Subsequent call hits cache with zero extra fetches
    const second = await loadFolderPreviewEntries('/root', fetcher, 2);
    expect(second.map((e) => e.name)).toEqual(['a.png', 'b.jpg']);
    expect(fetcher).toHaveBeenCalledTimes(3);

    // Invalidating a scanned child directory clears the cached root preview
    invalidateFolderPreviewForChanges([
      { kind: 'modified', path: '/root/sub1/b.jpg', entry: null },
    ]);
    await loadFolderPreviewEntries('/root', fetcher);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it('prefers raster images over SVGs and falls back to SVGs when no raster images exist', async () => {
    const mixed = vi.fn(async () => ({
      entries: [
        entry('icon.svg', '/mix/icon.svg', 'image', 1, 'image/svg+xml'),
        entry('photo.png', '/mix/photo.png', 'image', 2, 'image/png'),
      ],
      totalCount: 2,
    }));
    const mixedResult = await loadFolderPreviewEntries('/mix', mixed);
    expect(mixedResult.map((e) => e.name)).toEqual(['photo.png', 'icon.svg']);

    const svgOnly = vi.fn(async () => ({
      entries: [entry('logo.svg', '/svg/logo.svg', 'image', 1, 'image/svg+xml')],
      totalCount: 1,
    }));
    const svgResult = await loadFolderPreviewEntries('/svg', svgOnly);
    expect(svgResult.map((e) => e.name)).toEqual(['logo.svg']);
  });

  it('deduplicates concurrent requests and stops scanning after the dir budget', async () => {
    let calls = 0;
    const fetcher = vi.fn(async (dir: string) => {
      calls += 1;
      await Promise.resolve();
      const children = Array.from({ length: 12 }, (_, idx) =>
        entry(`d${idx}`, `${dir}/d${idx}`, 'folder'),
      );
      return { entries: children, totalCount: children.length };
    });

    const [a, b] = await Promise.all([
      loadFolderPreviewEntries('/budget', fetcher),
      loadFolderPreviewEntries('/budget', fetcher),
    ]);
    expect(a).toEqual([]);
    expect(b).toEqual([]);
    expect(calls).toBe(8);
  });
});

it('invalidates an in-flight scan before it can shadow the refreshed folder cover', async () => {
  const old = entry('old.jpg','/cover/old.jpg','image');
  const fresh = entry('fresh.jpg','/cover/fresh.jpg','image');
  let finish!: (value: { entries: IndexedEntrySummary[]; totalCount:number }) => void;
  const slow = loadFolderPreviewEntries('/cover', () => new Promise(resolve => { finish = resolve; }));
  invalidateFolderPreviewForChanges([{kind:'created',path:'/cover/fresh.jpg',entry:fresh}]);
  const fetchNew = vi.fn(async () => ({ entries:[fresh], totalCount:1 }));
  expect(await loadFolderPreviewEntries('/cover', fetchNew)).toEqual([fresh]);
  finish({entries:[old], totalCount:1});
  expect(await slow).toEqual([]);
  expect(await loadFolderPreviewEntries('/cover', fetchNew)).toEqual([fresh]);
  expect(fetchNew).toHaveBeenCalledTimes(1);
});

describe('FolderThumbCollage', () => {
  it('renders FolderGlyph when empty and falls back when all images fail', () => {
    const empty = render(<FolderThumbCollage urls={[]} />);
    expect(empty.container.querySelector('svg')).not.toBeNull();
    expect(empty.container.querySelector('.fl-fb-folder-collage')).toBeNull();
    empty.unmount();

    const failing = render(<FolderThumbCollage urls={['/bad.jpg']} />);
    const img = failing.container.querySelector('img')!;
    expect(img).not.toBeNull();
    fireEvent.error(img);
    expect(failing.container.querySelector('svg')).not.toBeNull();
    expect(failing.container.querySelector('.fl-fb-folder-collage')).toBeNull();
  });

  it('renders 1-4 mosaic in card mode and caps at 1 image in compact mode', () => {
    const urls = ['/1.jpg', '/2.jpg', '/3.jpg', '/4.jpg', '/5.jpg'];
    const full = render(<FolderThumbCollage urls={urls} />);
    expect(full.container.querySelector('.fl-fb-folder-collage')?.getAttribute('data-count')).toBe('4');
    expect(full.container.querySelectorAll('img')).toHaveLength(4);
    full.unmount();

    const compact = render(<FolderThumbCollage urls={urls} compact />);
    expect(compact.container.querySelector('.fl-fb-folder-collage')?.getAttribute('data-count')).toBe('1');
    expect(compact.container.querySelectorAll('img')).toHaveLength(1);
    expect(compact.container.querySelector('.fl-fb-folder-preview')?.classList.contains('is-compact')).toBe(true);
  });
});

describe('FileBrowserThumb folder previews', () => {
  it('fetches folder images, batches lod1 thumbnails, and renders the collage', async () => {
    const kernel = new FrontendKernel();
    vi.spyOn(kernel.bridge, 'toAssetUrl').mockImplementation((path) => `asset://${path}`);
    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd) => {
      if (cmd === IPC_COMMANDS.FS_LIST_CHILDREN) {
        return {
          parentPath: '/work/photos',
          entries: [
            entry('one.jpg', '/work/photos/one.jpg', 'image', 10, 'image/jpeg'),
            entry('two.png', '/work/photos/two.png', 'image', 20, 'image/png'),
          ],
          totalCount: 2,
          directFolderCount: 0,
          directFileCount: 2,
          totalRecursiveCount: 2,
        } as never;
      }
      if (cmd === IPC_COMMANDS.THUMB_REQUEST_BATCH) {
        return { queued: 2 } as never;
      }
      return undefined as never;
    });

    const { container } = render(
      <FileBrowserThumb
        ctx={kernel.ctx}
        bridge={kernel.bridge}
        item={{
          isDir: true,
          name: 'photos',
          path: '/work/photos',
          ext: '',
          category: 'folder',
          mtimeMs: 1,
        }}
      />,
    );

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        IPC_COMMANDS.THUMB_REQUEST_BATCH,
        expect.objectContaining({
          items: expect.arrayContaining([
            expect.objectContaining({ sourcePath: '/work/photos/one.jpg' }),
            expect.objectContaining({ sourcePath: '/work/photos/two.png' }),
          ]),
        }),
      );
    });

    const batch = invoke.mock.calls.find(([cmd]) => cmd === IPC_COMMANDS.THUMB_REQUEST_BATCH)![1] as { items: Array<{id:string}> };
    act(() => {
      kernel.ctx.emit('thumb:batch-ready', {
        generation: 1,
        items: [
          {
            id: batch.items[0]!.id,
            lodLevel: 'lod1',
            cachePath: '/cache/one.webp',
            assetUrl: null,
          },
          {
            id: batch.items[1]!.id,
            lodLevel: 'lod1',
            cachePath: '/cache/two.webp',
            assetUrl: null,
          },
        ],
      });
    });

    await waitFor(() => {
      const imgs = container.querySelectorAll('.fl-fb-folder-collage img');
      expect(imgs).toHaveLength(2);
      expect(imgs[0]?.getAttribute('src')).toBe('asset:///cache/one.webp');
      expect(imgs[1]?.getAttribute('src')).toBe('asset:///cache/two.webp');
    });
  });

  it('keeps FolderGlyph for empty folders', async () => {
    const kernel = new FrontendKernel();
    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockResolvedValue({
      parentPath: '/work/empty',
      entries: [],
      totalCount: 0,
      directFolderCount: 0,
      directFileCount: 0,
      totalRecursiveCount: 0,
    } as never);

    const { container } = render(
      <FileBrowserThumb
        ctx={kernel.ctx}
        bridge={kernel.bridge}
        item={{
          isDir: true,
          name: 'empty',
          path: '/work/empty',
          ext: '',
          category: 'folder',
          mtimeMs: 1,
        }}
      />,
    );

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        IPC_COMMANDS.FS_LIST_CHILDREN,
        expect.objectContaining({ parentPath: '/work/empty' }),
      );
    });
    expect(container.querySelector('svg')).not.toBeNull();
    expect(container.querySelector('.fl-fb-folder-collage')).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

it('a watch overflow only invalidates mosaics scanned inside its root, not a same-prefix sibling', async () => {
  const kernel = new FrontendKernel();
  const list = vi.fn(async (dir: string) => ({ entries: [entry('x.jpg', dir + '/x.jpg', 'image')], totalCount: 1 }));
  const folders = ['D:/photos', 'D:/photos/nested', 'D:/photos-old'];
  const stop = subscribeFolderPreviewInvalidation(() => {}, kernel.ctx);
  try {
    for (const dir of folders) await loadFolderPreviewEntries(dir, list);
    act(() => kernel.ctx.emit('fs:items-changed', {rootPath:'d:/PHOTOS/', changes:[], rescanRequired:true}));
    for (const dir of folders) await loadFolderPreviewEntries(dir, list);
    expect(list.mock.calls.map(([dir]) => dir)).toEqual([...folders, ...folders.slice(0, 2)]);
    // A malformed/missing root is not permission to empty all folder caches.
    invalidateFolderPreviewForChanges([], true);
    for (const dir of folders) await loadFolderPreviewEntries(dir, list);
    expect(list).toHaveBeenCalledTimes(5);
  } finally { stop(); kernel.dispose(); }
});

it('isolates generated mosaic URLs by media provider version and rejects a stale result after a source change', async () => {
  const kernel = new FrontendKernel();
  const pending: string[] = [];
  const photo = entry('same.jpg','D:/coherence/same.jpg','image',42,'image/jpeg');
  const fetch = vi.fn(async () => ({entries:[photo], totalCount:1}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_REQUEST_BATCH, ({items}) => {
    pending.push(...items.map(x => x.id)); return {queued:items.length};
  });
  const deliver = (id:string, url:string) => act(() => kernel.ctx.emit('thumb:batch-ready',{
    generation:1, items:[{id,lodLevel:'lod1' as const,cachePath:'',assetUrl:url}],
  }));
  const view = render(<FolderThumb ctx={kernel.ctx} bridge={kernel.bridge} folderPath="D:/coherence" listChildren={fetch}/>);
  const src = () => view.container.querySelector('img')?.getAttribute('src');
  const provider = (version:string) => kernel.ctx.assetMedia.registerFileMedia({id:'fixture.jpg',version,
    thumbnailExtensions:['jpg'],previewExtensions:[],preview:() => null});
  try {
    await waitFor(() => expect(pending).toHaveLength(1)); deliver(pending[0]!, '/native.jpg');
    expect(src()).toBe('/native.jpg');
    act(() => { provider('1'); });
    await waitFor(() => expect(pending).toHaveLength(2)); expect(src()).toBeUndefined();
    deliver(pending[1]!, '/v1.jpg'); expect(src()).toBe('/v1.jpg');
    let disable!: () => void;
    act(() => { disable = provider('2'); });
    await waitFor(() => expect(pending).toHaveLength(3));
    act(() => kernel.ctx.emit('fs:items-changed',{rootPath:'D:/coherence', changes:[{kind:'modified',path:photo.path,entry:null}],rescanRequired:false}));
    await waitFor(() => expect(pending).toHaveLength(4));
    deliver(pending[2]!, '/obsolete.jpg'); expect(src()).toBeUndefined();
    deliver(pending[3]!, '/v2-new.jpg'); expect(src()).toBe('/v2-new.jpg');
    act(() => disable()); await waitFor(() => expect(pending).toHaveLength(5));
    deliver(pending[4]!, '/native-new.jpg'); expect(src()).toBe('/native-new.jpg');
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally { view.unmount(); kernel.dispose(); }
});

it('respects watch changes between card unmount and remount while keeping the other folder warm', async () => {
  const kernel = new FrontendKernel();
  let name = 'old.jpg';
  const list = vi.fn(async (dir:string) => ({entries:[entry(name, dir+'/'+name, 'image')],totalCount:1}));
  const a='D:/inactive-folders/a', b='D:/inactive-folders/b';
  try {
    const unmount = subscribeFolderPreviewInvalidation(() => {}, kernel.ctx);
    await loadFolderPreviewEntries(a,list); await loadFolderPreviewEntries(b,list); unmount();
    name='new.jpg';
    act(() => kernel.ctx.emit('fs:items-changed',{rootPath:a,rescanRequired:true,changes:[]}));
    const remount = subscribeFolderPreviewInvalidation(() => {}, kernel.ctx);
    expect((await loadFolderPreviewEntries(a,list))[0]?.name).toBe('new.jpg');
    expect((await loadFolderPreviewEntries(b,list))[0]?.name).toBe('old.jpg');
    expect(list).toHaveBeenCalledTimes(3); remount();
  } finally { kernel.dispose(); }
});
