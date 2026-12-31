import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { WorkspaceOutlet, WorkspaceScope } from '@core/shell/WorkspaceScope';
import type { CanvasItem, PublicArchiveEntry, PublicArchiveStoreFile } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { featurePublicArchivePlugin } from '../feature-public-archive';
import { PublicArchivePanel } from '../feature-public-archive/components/PublicArchivePanel';

import {
  archiveItem,
  archiveListing,
  entryIdsFor,
  LIBRARY,
} from '../feature-public-archive/logic/archiveBrowser';

const kernels: FrontendKernel[] = [];

function createKernel(isTauri = false) {
  const kernel = new FrontendKernel();
  kernels.push(kernel);
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(isTauri);
  return kernel;
}

beforeEach(() => {
  localStorage.removeItem('filelane.publicArchive.v1');
});

afterEach(async () => {
  cleanup();
  while (kernels.length > 0) {
    await kernels.pop()!.dispose();
  }
  localStorage.removeItem('filelane.publicArchive.v1');
  vi.restoreAllMocks();
});

describe('feature-public-archive plugin', () => {
  it.each(['browse', 'project'] as const)(
    'opens the initially closed panel from %s',
    async (workspace) => {
      const kernel = createKernel();
      kernel.registerPlugin(featurePublicArchivePlugin);
      await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);
      render(
        <WorkspaceScope kernel={kernel} workspace={workspace} active>
          <WorkspaceOutlet region="toolbar" />
          <WorkspaceOutlet region="dialog" />
        </WorkspaceScope>,
      );
      const trigger = screen.getByRole('button', { name: '快捷资产库' });
      fireEvent.click(trigger);
      expect(screen.getByLabelText('搜索资产库')).toBeTruthy();
      fireEvent.click(trigger);
      expect(screen.queryByLabelText('搜索资产库')).toBeNull();
    },
  );

  it('registers workspace contributions and cleans up when disabled', async () => {
    const kernel = createKernel(false);
    kernel.registerPlugin(featurePublicArchivePlugin);
    await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);

    expect(kernel.ctx.get('publicArchive')).toBeTruthy();
    const contribIds = kernel.ui.getSnapshot().workspaceContributions.map((c) => c.id);
    expect(contribIds).toContain('public-archive.toolbar');
    expect(contribIds).toContain('public-archive.panel');
    expect(kernel.ui.getSnapshot().workspaceContributions
      .find(c => c.id === 'public-archive.panel')?.workspaces).toContain('studio');

    await kernel.disablePlugin(featurePublicArchivePlugin.manifest.id);
    expect(kernel.ctx.get('publicArchive')).toBeUndefined();
    const afterIds = kernel.ui.getSnapshot().workspaceContributions.map((c) => c.id);
    expect(afterIds).not.toContain('public-archive.toolbar');
    expect(afterIds).not.toContain('public-archive.panel');
  });

  it('adds a canvas item into the public archive and references it into another project with enriched metadata', async () => {
    const kernel = createKernel(false);
    kernel.registerPlugin(featurePublicArchivePlugin);
    await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);

    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: 'Project A',
      rootPath: 'D:/Projects/A',
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 1200,
        height: 800,
        bounds: { minX: 0, minY: 0, maxX: 1200, maxY: 800 },
      },
      items: [],
      relations: [],
      savedAt: '2026-12-30T00:00:00.000Z',
    });

    const sourceItem: CanvasItem = {
      id: 'logo-1',
      kind: 'image',
      title: '品牌 Logo',
      sourcePath: 'D:/Assets/brand-logo.png',
      archiveSource: null,
      mimeType: 'image/png',
      position: { x: 100, y: 100 },
      size: { width: 200, height: 120 },
      rotation: 0,
      zIndex: 1,
      parentGroupId: null,
      displayUrl: null,
      loadedLod: 'lod0',
      metadata: {},
    };

    const service = kernel.ctx.get('publicArchive')!;
    const entry = await service.addFromCanvasItem(sourceItem, 'asset');
    expect(entry.title).toBe('品牌 Logo');
    expect(entry.originProject).toBe('A');
    expect(entry.fileMeta?.ext).toBe('png');

    // Switch to Project B and reference the archived logo.
    kernel.state.loadWorkspaceDocument({
      version: 1,
      name: 'Project B',
      rootPath: 'D:/Projects/B',
      viewport: {
        x: 0,
        y: 0,
        zoom: 1,
        width: 1200,
        height: 800,
        bounds: { minX: 0, minY: 0, maxX: 1200, maxY: 800 },
      },
      items: [],
      relations: [],
      savedAt: '2026-12-30T00:00:00.000Z',
    });

    const res = await service.addToCurrentProject(entry, 'reference');
    expect(res.ok).toBe(true);
    const added = kernel.state.getState().items.get(res.itemId!);
    expect(added).toBeTruthy();
    expect(added?.sourcePath).toBe('D:/Assets/brand-logo.png');
    expect(added?.metadata.isRef).toBe(true);
    expect(added?.metadata.publicArchiveId).toBe(entry.id);
    expect(added?.metadata.publicArchiveMode).toBe('reference');
    expect(added?.metadata.publicArchiveOrigin).toBe('A');
  });

  it('supports palette creation, search filtering, and CDR template slot scanning', async () => {
    const kernel = createKernel(true);
    vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd, args) => {
      if (cmd === IPC_COMMANDS.PUBLIC_ARCHIVE_LOAD) {
        return {
          filePath: 'C:/cfg/public-archive.json',
          store: {
            version: 1,
            storageDir: 'C:/cfg',
            updatedAt: '2026-12-30T00:00:00.000Z',
            entries: [
              {
                id: 'tpl-1',
                kind: 'template',
                title: '展板母版',
                category: 'CDR 模板',
                tags: ['模板'],
                sourcePath: 'D:/Templates/board.cdr',
                fileMeta: { ext: 'cdr' },
                templateSlots: [],
                createdAt: '2026-12-30T00:00:00.000Z',
                updatedAt: '2026-12-30T00:00:00.000Z',
              },
            ],
          },
        };
      }
      if (cmd === IPC_COMMANDS.PUBLIC_ARCHIVE_SAVE) {
        return {
          saved: true,
          filePath: 'C:/cfg/public-archive.json',
          store: (args as { store: unknown }).store,
        };
      }
      if (cmd === IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE) {
        return {
          path: 'D:/Templates/board.cdr',
          exists: true,
          fileMeta: { ext: 'cdr', sizeBytes: 1024 },
          templateSlots: [
            {
              key: '主标题',
              kind: 'text',
              label: '主标题',
              pageIndex: 1,
              layerName: '@text:主标题',
              defaultValue: '标题',
            },
          ],
        };
      }
      throw new Error(`Unexpected command: ${String(cmd)}`);
    });

    kernel.registerPlugin(featurePublicArchivePlugin);
    await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);

    const service = kernel.ctx.get('publicArchive')!;
    await service.reload();
    service.openPanel('all');

    render(<PublicArchivePanel ctx={kernel.ctx} />);
    for (const label of ['全部', '素材', 'CDR / TraceDraw 模板', '配色方案']) {
      expect(
        screen.getByRole('tab', { name: label }).querySelector('svg[aria-hidden="true"]'),
      ).not.toBeNull();
    }

    fireEvent.click(await screen.findByText('展板母版.cdr'));
    fireEvent.click(screen.getByRole('button', { name: '扫描槽位' }));

    await waitFor(() => {
      expect(screen.getByText('@text:主标题')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '新建配色方案' }));
    fireEvent.change(screen.getByLabelText('配色方案名称'), { target: { value: '主视觉蓝橙' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(screen.getByText('主视觉蓝橙')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('搜索资产库'), { target: { value: '蓝橙' } });
    expect(screen.getByText('主视觉蓝橙')).toBeTruthy();
    expect(screen.queryByText('展板母版.cdr')).toBeNull();
  });
});

const sourceEntry: PublicArchiveEntry = {
  id: 'asset-1',
  kind: 'asset',
  title: '会场图',
  sourcePath: 'D:/档案/files/1/会场图.jpg',
  tags: [],
  category: '初稿',
  createdAt: 't0',
  updatedAt: 't0',
};
const sourceStore: PublicArchiveStoreFile = {
  storageDir: 'D:/档案',
  version: 2,
  entries: [sourceEntry],
  updatedAt: 'revision-original',
};

it.each([1, 2, 3, 99])('validates asset library version %i on load', async (version) => {
  const kernel = createKernel(true);
  kernel.bridge.setMockHandler('public-archive:load', () => ({
    store: { ...sourceStore, version },
    filePath: 'D:/档案',
  }));
  kernel.registerPlugin(featurePublicArchivePlugin);
  await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);
  const service = kernel.ctx.publicArchive!;
  if (version === 99) {
    await expect(service.reload()).rejects.toThrow('不支持的资产库版本');
    expect(service.getLoadError()).toContain('不支持的资产库版本');
    expect(service.getEntries()).toEqual([]);
  } else {
    await service.reload();
    expect(service.getLoadError()).toBe('');
    expect(service.getStore()).toMatchObject({ version, entries: [sourceEntry] });
  }
});

it('uses the last server revision and preserves newer edits when two panels edit one entry', async () => {
  const kernel = createKernel(true);
  let revision = 0;
  let diskStore = sourceStore;
  const save = vi.fn(
    ({
      store,
      expectedUpdatedAt,
    }: {
      store: PublicArchiveStoreFile;
      expectedUpdatedAt?: string;
    }) => {
      if (expectedUpdatedAt !== diskStore.updatedAt) throw Error('清单已更改，请刷新');
      diskStore = { ...store, updatedAt: 'server-' + ++revision };
      return { saved: true, filePath: 'D:/档案/public-archive.json', store: diskStore };
    },
  );
  kernel.bridge.setMockHandler('public-archive:load', () => ({
    store: diskStore,
    filePath: 'D:/档案/public-archive.json',
  }));
  kernel.bridge.setMockHandler('public-archive:save', save);
  kernel.registerPlugin(featurePublicArchivePlugin);
  await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);
  const service = kernel.ctx.publicArchive!;
  await service.reload();
  const form = { storageDir: 'D:/档案', original: sourceEntry };
  await service.changeLabel('groups', '初稿', '确认稿');
  await service.upsertEntry({ ...sourceEntry, note: '已核对大小' }, form);
  expect(save.mock.calls.map(([req]) => req.expectedUpdatedAt)).toEqual([
    'revision-original',
    'server-1',
  ]);
  expect(service.getEntries()[0]).toMatchObject({ category: '确认稿', note: '已核对大小' });
  await expect(service.upsertEntry({ ...sourceEntry, category: '其他' }, form)).rejects.toThrow(
    '其他编辑',
  );
  expect(save).toHaveBeenCalledTimes(2);

  // A different process wrote to disk. Its revision is authoritative, not our UI timestamp.
  diskStore = { ...diskStore, updatedAt: 'another-process', tags: ['新标签'] };
  await expect(service.changeLabel('tags', '', '另一个标签')).rejects.toThrow('请刷新');
  expect(service.getStore().updatedAt).toBe('server-2');
  await service.reload();
  await service.changeLabel('tags', '', '另一个标签');
  expect(service.getStore().tags).toEqual(['新标签', '另一个标签']);
});

it('discards previous-library selections and drafts when switching folders with a quick panel open', async () => {
  const kernel = createKernel(true);
  kernel.bridge.setMockHandler('public-archive:load', () => ({
    store: sourceStore,
    filePath: 'D:/档案/public-archive.json',
  }));
  kernel.bridge.setMockHandler('host:pick-directory', () => ({ path: 'E:/新档案' }));
  kernel.bridge.setMockHandler('public-archive:set-directory', () => ({
    store: {
      ...sourceStore,
      storageDir: 'E:/新档案',
      entries: [{ ...sourceEntry, title: '新资料' }],
    },
    filePath: 'E:/新档案/public-archive.json',
  }));
  kernel.registerPlugin(featurePublicArchivePlugin);
  await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);
  const service = kernel.ctx.publicArchive!;
  await service.reload();
  service.openPanel('all');
  render(<PublicArchivePanel ctx={kernel.ctx} />);
  fireEvent.change(screen.getByLabelText('搜索资产库'), { target: { value: '会场图' } });
  fireEvent.click(screen.getByText('会场图.jpg'));
  fireEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect(screen.getByLabelText('档案名称')).toBeInTheDocument();
  await act(async () => {
    const switchLibrary = service.selectDirectory();
    // The old view can still enqueue actions while the system picker is open.
    const pendingRemove = service.removeEntry(sourceEntry.id);
    await switchLibrary;
    await expect(pendingRemove).rejects.toThrow('文件夹已切换');
  });
  expect(screen.queryByLabelText('档案名称')).not.toBeInTheDocument();
  expect(screen.getByLabelText('搜索资产库')).toHaveValue('');
  expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument();
  expect(screen.getByText('新资料.jpg')).toBeInTheDocument();
  await expect(
    service.upsertEntry(
      { ...sourceEntry, title: '旧修改' },
      { storageDir: 'D:/档案', original: sourceEntry },
    ),
  ).rejects.toThrow('文件夹已切换');
});

it('retains the last good store and blocks edits after a failed reload until the same library is readable', async () => {
  const kernel = createKernel(true);
  let fail = false;
  kernel.bridge.setMockHandler('public-archive:load', () => {
    if (fail) throw Error('索引暂时不可读');
    return { store: sourceStore, filePath: 'D:/档案/public-archive.json' };
  });
  const save = vi.fn(({ store }: { store: PublicArchiveStoreFile }) => ({
    saved: true,
    store,
    filePath: 'D:/档案/public-archive.json',
  }));
  kernel.bridge.setMockHandler('public-archive:save', save);
  kernel.registerPlugin(featurePublicArchivePlugin);
  await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);
  const service = kernel.ctx.publicArchive!;
  await service.reload();
  fail = true;
  await expect(service.reload()).rejects.toThrow('索引暂时不可读');
  expect(service.getLoadError()).toContain('索引暂时不可读');
  await expect(service.removeEntry(sourceEntry.id)).rejects.toThrow('未能加载');
  expect(save).not.toHaveBeenCalled();
  expect(service.getEntries()).toEqual([sourceEntry]);
  fail = false;
  await service.reload();
  await service.changeLabel('tags', '', '新标签');
  expect(save).toHaveBeenCalledOnce();
  expect(service.getLoadError()).toBe('');
});

it('presents real empty collection roots and empty nested folders as navigable directories, not fake files', () => {
  const leaf = (collection: string, suffix: string, id: string): PublicArchiveEntry => ({
    ...sourceEntry,
    id,
    title: suffix.split('/').at(-1) || collection,
    collection,
    collectionPath: suffix,
    sourcePath: 'D:/档案/files/bundle/' + collection + (suffix ? '/' + suffix : ''),
    fileMeta: { ext: '', isDirectory: true },
  });
  const entries = [
    leaf('酒店', '照片/待提交', 'leaf'),
    leaf('空资料', '', 'root'),
    { ...sourceEntry, collection: '酒店', collectionPath: '照片/会场图.jpg' },
  ];
  const all = entries.map(archiveItem);
  const list = (part: string) =>
    archiveListing(all, {
      directory: LIBRARY + part,
      group: null,
      tag: '',
      type: '',
      ext: '',
      query: '',
    }).items;
  const roots = list('');
  expect(roots.find((i) => i.name === '空资料')).toMatchObject({
    path: 'D:/档案/files/bundle/空资料',
    isDir: true,
    itemCount: 0,
  });
  expect(list('/空资料')).toEqual([]);
  const child = list('/酒店/照片').find((i) => i.name === '待提交')!;
  expect(child).toMatchObject({
    isDir: true,
    path: 'D:/档案/files/bundle/酒店/照片/待提交',
    relPath: '资料库/酒店/照片/待提交',
  });
  expect(list('/酒店/照片/待提交')).toEqual([]);
  expect(entryIdsFor([child], all)).toEqual(['leaf']);
  expect(new Set(entryIdsFor(roots, all))).toEqual(new Set(['leaf', 'root', 'asset-1']));
});
