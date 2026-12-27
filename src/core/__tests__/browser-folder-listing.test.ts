import { describe, expect, it, vi } from 'vitest';
import type { IndexedEntrySummary } from '@shared/domain';
import { listFolderGroups } from '../browser-workspace/logic/folderListing';

function entry(path: string, kind: IndexedEntrySummary['kind']): IndexedEntrySummary {
  return {
    id: path,
    path,
    name: path.split('/').at(-1)!,
    kind,
    size: 0,
    mtimeMs: 0,
    mimeType: null,
  };
}

describe('folder group listing', () => {
  it('paginates and groups entries by their relative parent folder', async () => {
    const pages: Record<string, IndexedEntrySummary[]> = {
      '/work': [entry('/work/docs', 'folder'), entry('/work/root.txt', 'file')],
      '/work/docs': [entry('/work/docs/images', 'folder'), entry('/work/docs/a.txt', 'file')],
      '/work/docs/images': [entry('/work/docs/images/a.png', 'image')],
    };
    const listPage = vi.fn(async (path: string, offset: number) => ({
      entries: pages[path]!.slice(offset, offset + 1),
      totalCount: pages[path]!.length,
    }));
    const batches: string[] = [];
    const entries = await listFolderGroups(
      '/work',
      listPage,
      () => false,
      (batch) => {
        batches.push(...batch.map((item) => item.folderDisplayPath!));
      },
    );
    expect(entries.map((item) => item.folderDisplayPath)).toEqual([
      '根目录',
      '根目录',
      'docs',
      'docs',
      'docs/images',
    ]);
    expect(batches).toEqual(entries.map((item) => item.folderDisplayPath));
    expect(listPage).toHaveBeenCalledWith('/work', 1);
  });

  it('keeps inaccessible folders visible and stops after cancellation', async () => {
    let cancelled = false;
    const listPage = vi.fn(async (path: string) => {
      if (path === '/work') return { entries: [entry('/work/private', 'folder')], totalCount: 1 };
      throw new Error('Access denied');
    });
    expect(await listFolderGroups('/work', listPage, () => false)).toHaveLength(1);
    listPage.mockClear();
    expect(
      await listFolderGroups(
        '/work',
        listPage,
        () => cancelled,
        () => {
          cancelled = true;
        },
      ),
    ).toEqual([]);
    expect(listPage).toHaveBeenCalledTimes(1);
  });
});
