import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { FileOperationsScope } from '@core/file-tools/FileOperations';
import { WorkspaceScope, WorkspaceOutlet } from '@core/shell/WorkspaceScope';
import { FileBrowserView } from '@core/file-browser';
import { dispatchFileDrop, resolveExternalDropTarget } from '@core/file-tools/externalDrop';
import type { PublicArchiveEntry, PublicArchiveStoreFile } from '@shared/domain';
import { featurePublicArchivePlugin } from '../feature-public-archive';
import {
  archiveItem,
  archiveListing,
  assetType,
  LIBRARY,
} from '../feature-public-archive/logic/archiveBrowser';
import { quickDropTarget } from '../feature-public-archive/logic/quickDrop';
import { applyArchiveItems } from '../feature-public-archive/components/ArchiveProjectActions';
import { PublicArchivePanel } from '../feature-public-archive/components/PublicArchivePanel';

const original = document.elementFromPoint;
let kernel: FrontendKernel;
function hotel(id: string, rel: string): PublicArchiveEntry {
  return {
    id,
    title: rel.split('/').pop()!.split('.')[0]!,
    category: '酒店',
    kind: 'asset',
    tags: ['场地'],
    collection: '海景酒店',
    collectionPath: rel,
    sourcePath: 'D:/素材/files/item-1/海景酒店/' + rel,
    createdAt: '2026-12-30',
    updatedAt: '2026-12-30',
  };
}
const entries = [
  hotel('a', '会场/平面图.pdf'),
  hotel('b', '会场/照片/门厅.jpg'),
  hotel('c', '大厅.blend'),
];
async function setup(tags = [{ key: '场地', count: entries.length }]) {
  kernel = new FrontendKernel();
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  const store: PublicArchiveStoreFile = {
    version: 2,
    storageDir: 'D:/素材',
    entries,
    updatedAt: '1',
  };
  kernel.bridge.setMockHandler('public-archive:load', () => ({
    filePath: 'D:/素材/public-archive.json',
    store,
  }));
  kernel.bridge.setMockHandler('public-archive:save', ({ store }) => ({
    saved: true,
    filePath: 'D:/素材/public-archive.json',
    store,
  }));
  kernel.bridge.setMockHandler('asset-vault:list', () => ({
    activeVaultId: 'vault-1',
    vaults: [{ id: 'vault-1', name: '测试资产库', dir: 'D:/素材', active: true, entryCount: entries.length, exists: true }],
  }));
  kernel.bridge.setMockHandler('asset-vault:get-facets', () => ({
    vaultId: 'vault-1',
    vaultName: '测试资产库',
    vaultDir: 'D:/素材',
    totalCount: entries.length,
    totalBytes: 0,
    sources: [
      { id: 'managed-default', mode: 'managed' as const, kind: 'managed' as const, name: '托管拷贝区', rootPath: null, count: entries.length },
      { id: 'watched', mode: 'indexed' as const, kind: 'watch_folder' as const, name: '本地资料', rootPath: 'E:/incoming', count: 0 },
    ],
    virtualFolders: [{ id: 'vf', name: '活动资料', parentId: null, order: 0, count: 0 }],
    smartFolders: [],
    collections: [{ key: '海景酒店', count: entries.length }],
    categories: [{ key: '酒店', count: entries.length }],
    tags,
    exts: [{ key: 'pdf', count: 1 }, { key: 'jpg', count: 1 }, { key: 'blend', count: 1 }],
    kinds: [{ key: 'asset', count: entries.length }],
    statuses: [{ key: 'online', count: entries.length }],
    storageModes: [{ key: 'managed', count: entries.length }],
    unclassifiedCount: 0,
    untaggedCount: 0,
    trashedCount: 0,
    tagGroups: [],
    sourceDomains: [],
  }));
  kernel.bridge.setMockHandler('asset-vault:query-layout', () => ({
    vaultId: 'vault-1',
    totalCount: entries.length,
    elapsedMs: 1,
    items: entries.map((e) => ({
      id: e.id,
      aspectRatio: 4 / 3,
      thumbState: 'none' as const,
      isDir: false,
      ext: e.sourcePath?.split('.').pop()?.toLowerCase() ?? '',
      kind: e.kind,
      storageMode: 'managed' as const,
      status: 'online' as const,
      rev: e.updatedAt,
    })),
  }));
  kernel.bridge.setMockHandler('asset-vault:fetch-window', ({ ids }) => ({
    vaultId: 'vault-1',
    entries: entries.filter((e) => ids.includes(e.id)),
  }));
  kernel.registerPlugin(featurePublicArchivePlugin);
  await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);
  const service = kernel.ctx.get('publicArchive')!;
  await service.reload();
  return service;
}
afterEach(async () => {
  cleanup();
  localStorage.removeItem('filelane.archive.nav-section.v1.desktop');
  document.elementFromPoint = original;
  await kernel?.dispose();
  vi.restoreAllMocks();
});
it('limits sidebar tags while searching the full list and resets after clearing search', async () => {
  await setup(Array.from({ length: 1000 }, (_, i) => ({ key: `生成标签${i}`, count: 1000 - i })));
  const Workspace = kernel.workspace.listEngines().find(e => e.id === featurePublicArchivePlugin.manifest.id)!.component;
  render(
    <FileOperationsScope kernel={kernel}>
      <WorkspaceScope kernel={kernel} active workspace="archive">
        <Workspace ctx={kernel.ctx} />
      </WorkspaceScope>
    </FileOperationsScope>,
  );
  fireEvent.click(screen.getByRole('button', { name: '标签' }));
  const more = await screen.findByText('显示更多（剩余 976）');
  expect(screen.queryByText('生成标签24')).toBeNull();
  fireEvent.click(more);
  expect(screen.getByText('生成标签24')).toBeTruthy();
  const search = screen.getByLabelText('筛选侧栏标签');
  fireEvent.change(search, { target: { value: '生成标签999' } });
  expect(screen.getByText('生成标签999')).toBeTruthy();
  fireEvent.change(search, { target: { value: '' } });
  expect(screen.queryByText('生成标签24')).toBeNull();
});

it('forwards AI indexing counts and terminal events to archive subscribers', async () => {
  await setup();
  const receive = vi.fn();
  const unsubscribe = kernel.ctx.on('asset-vault:ai-progress', receive);
  const progress = {
    vaultId: 'vault', runId: 'run', mode: 'all', phase: 'running',
    processed: 3, total: 4, succeeded: 2, failed: 0, skipped: 1,
  };
  const done = { ...progress, phase: 'done', processed: 4, succeeded: 3 };
  kernel.bridge['dispatchPushEvent']('asset-vault:ai-progress', progress);
  kernel.bridge['dispatchPushEvent']('asset-vault:ai-progress', done);
  unsubscribe();
  expect(receive.mock.calls).toEqual([[progress], [done]]);
});

it('waits for copy or link, targets the dropped virtual folder and cancels without writing', async () => {
  await setup();
  const save = vi.fn(async () => ({ count: 1, entries: [] }));
  kernel.bridge.setMockHandler('asset-vault:import-managed', save);
  const Workspace = kernel.workspace.listEngines().find(e => e.id === featurePublicArchivePlugin.manifest.id)!.component;
  render(
    <FileOperationsScope kernel={kernel}>
      <WorkspaceScope kernel={kernel} active workspace="archive">
        <Workspace ctx={kernel.ctx} />
      </WorkspaceScope>
    </FileOperationsScope>,
  );
  fireEvent.click(screen.getByRole('button', { name: '虚拟文件夹' }));
  const folder = await screen.findByText('活动资料');
  document.elementFromPoint = () => folder;
  const send = () => act(() => {
    const target = resolveExternalDropTarget(1, 1)!;
    expect(dispatchFileDrop(['C:/A/logo.pdf'], target, { x: 1, y: 1 })).toBe(true);
  });
  send();
  fireEvent.keyDown(screen.getByRole('dialog', { name: '选择入库方式' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: '选择入库方式' })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  for (const link of [true, false]) {
    await act(async () => { send(); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: link ? '链接入库' : '复制入库' })); });
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
      paths: ['C:/A/logo.pdf'], folderIds: ['vf'], vaultId: 'vault-1', link,
    }));
  }
  expect(save).toHaveBeenCalledTimes(2);
});

it('copies to a dropped ordinary source directory, not the vault managed area', async () => {
  await setup();
  const copy = vi.fn(() => ({ newPath: 'E:/incoming/logo.pdf' }));
  const scan = vi.fn(() => ({ taskId: 'scan' }));
  const save = vi.fn(() => ({ count: 0, entries: [] }));
  kernel.bridge.setMockHandler('fs:copy-entry', copy);
  kernel.bridge.setMockHandler('asset-vault:rescan-source', scan);
  kernel.bridge.setMockHandler('asset-vault:import-managed', save);
  const Workspace = kernel.workspace.listEngines().find(e => e.id === featurePublicArchivePlugin.manifest.id)!.component;
  render(
    <FileOperationsScope kernel={kernel}>
      <WorkspaceScope kernel={kernel} active workspace="archive">
        <Workspace ctx={kernel.ctx} />
      </WorkspaceScope>
    </FileOperationsScope>,
  );
  const folder = await screen.findByText('本地资料');
  document.elementFromPoint = () => folder;
  act(() => {
    expect(dispatchFileDrop(['C:/A/logo.pdf'], resolveExternalDropTarget(1, 1)!, { x: 1, y: 1 })).toBe(true);
  });
  expect(screen.getByRole('dialog')).toHaveTextContent('E:/incoming');
  fireEvent.click(screen.getByRole('button', { name: '复制到文件夹' }));
  await waitFor(() => expect(scan).toHaveBeenCalledWith({ sourceId: 'watched' }));
  expect(copy).toHaveBeenCalledExactlyOnceWith({ sourcePath: 'C:/A/logo.pdf', targetDir: 'E:/incoming' });
  expect(save).not.toHaveBeenCalled();
});

it('refreshes the visible index on desktop pushes and retries a failed thumbnail on replacement', async () => {
  await setup();
  const Workspace = kernel.workspace.listEngines().find((e) => e.id === featurePublicArchivePlugin.manifest.id)!.component;
  const view = render(
    <FileOperationsScope kernel={kernel}>
      <WorkspaceScope kernel={kernel} active workspace="archive">
        <Workspace ctx={kernel.ctx} />
      </WorkspaceScope>
    </FileOperationsScope>,
  );
  const center = within(view.container.querySelector<HTMLElement>('.fl-vault-viewport')!);
  await center.findByText('平面图');
  let rev = 'before';
  kernel.bridge.setMockHandler('asset-vault:query-layout', () => ({
    vaultId: 'vault-1', totalCount: 1, elapsedMs: 1,
    items: [{ id: 'b', aspectRatio: 1, thumbState: 'pending', isDir: false, ext: 'jpg',
      kind: 'asset', storageMode: 'indexed', status: 'online', rev } as const],
  }));
  const notify = () => kernel.bridge['dispatchPushEvent']('asset-vault:entries-changed', {
    vaultId: 'vault-1', reason: 'watch', ids: ['b'],
  });
  const image = () => view.container.querySelector<HTMLImageElement>('.fl-vault-card img');
  notify();
  await waitFor(() => expect(image()?.src).toContain('before'));
  fireEvent.error(image()!);
  expect(image()).toBeNull();
  rev = 'after';
  notify();
  await waitFor(() => expect(image()?.src).toContain('after'));

  // A transient protocol error can leave the same file revision in the layout.
  fireEvent.error(image()!);
  expect(image()).toBeNull();
  const rescan = vi.fn(() => ({ taskId: 'retry' }));
  kernel.bridge.setMockHandler('asset-vault:rescan-source', rescan);
  fireEvent.click(screen.getByRole('button', { name: '刷新资产库' }));
  await waitFor(() => expect(image()?.src).toContain('after'));
  expect(rescan).toHaveBeenCalledTimes(1);
});

it('lists project folders, searches nested photos and filters common source formats', () => {
  const files = entries.map(archiveItem);
  const filter = {
    directory: LIBRARY + '/海景酒店',
    group: null,
    tag: '',
    type: '',
    ext: '',
    query: '',
  };
  const list = archiveListing(files, filter).items;
  expect(list[0]).toMatchObject({
    isDir: true,
    name: '会场',
    path: 'D:/素材/files/item-1/海景酒店/会场',
    itemCount: 2,
  });
  expect(archiveListing(files, { ...filter, query: '照片 场地' }).items.map((i) => i.id)).toEqual([
    'b',
  ]);
  expect(archiveListing(files, { ...filter, ext: 'pdf' }).items.map((i) => i.id)).toEqual(['a']);
  expect(
    ['cdr', 'PSD', 'ai', 'obj', 'blend', 'fbx', 'pdf', 'jpg'].map((ext) =>
      assetType(archiveItem(hotel('file', 'test.' + ext))),
    ),
  ).toEqual([
    '平面设计',
    '平面设计',
    '平面设计',
    '3D 模型与工程',
    '3D 模型与工程',
    '3D 模型与工程',
    'PDF',
    '图片',
  ]);
});
it('registers a standalone workspace and browses assets via virtualized viewport and both rails', async () => {
  await setup();
  const engine = kernel.workspace
    .listEngines()
    .find((e) => e.id === featurePublicArchivePlugin.manifest.id)!;
  expect(engine.standalone).toBe(true);
  const Workspace = engine.component;
  const view = render(
    <FileOperationsScope kernel={kernel}>
      <WorkspaceScope kernel={kernel} active workspace="archive">
        <Workspace ctx={kernel.ctx} />
      </WorkspaceScope>
    </FileOperationsScope>,
  );
  // Asset cards render in the virtualized viewport with zero thumb requests when thumbState is 'none'
  const center = within(view.container.querySelector<HTMLElement>('.fl-vault-viewport')!);
  await waitFor(() => expect(center.getByText('平面图')).toBeTruthy());
  expect(view.container.querySelectorAll('.fl-vault-card img')).toHaveLength(0);
  fireEvent.click(center.getByText('平面图'));
  await waitFor(() => expect(screen.getByRole('button', { name: '编辑档案' })).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: '收起资产详情' }));
  expect(screen.getByRole('button', { name: '展开资产详情' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '收起资产库导航' }));
  expect(screen.getByRole('button', { name: '等高流视图' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '瀑布流视图' }));
  expect(screen.getByRole('button', { name: '瀑布流视图' }).getAttribute('aria-pressed')).toBe('true');
  expect(center.getByText('平面图').closest('.fl-vault-card')?.classList.contains('is-selected')).toBe(true);
  expect(screen.getByRole('button', { name: '展开资产库导航' })).toBeTruthy();
});
it('keeps edits ordered, propagates group and tag changes, and preserves entries on failed writes', async () => {
  const service = await setup();
  await Promise.all([
    service.changeLabel('groups', '酒店', '客户'),
    service.changeLabel('tags', '场地', '现场'),
  ]);
  await service.updateSelection(['a', 'c'], { group: '方案', addTags: ['3D', '现场'] });
  expect(service.getEntries()[0]).toMatchObject({ category: '方案', tags: ['现场', '3D'] });
  await service.changeLabel('groups', '方案', '');
  expect(service.getEntries()[0]?.category).toBe('');
  kernel.bridge.setMockHandler('public-archive:save', () => {
    throw Error('disk full');
  });
  await expect(service.removeEntry('a')).rejects.toThrow('disk full');
  expect(service.getEntries()).toHaveLength(3);
});
it('sends a browse drag to the quick panel without transferring the source; toolbar uses the same importer', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const service = await setup();
  const importer = vi.fn().mockResolvedValue({ store: service.getStore(), count: 1 });
  kernel.bridge.setMockHandler('public-archive:import', importer);
  const move = vi.fn();
  service.openPanel();
  const file = { ...archiveItem(entries[0]!), name: 'incoming.pdf', path: 'C:/A/incoming.pdf' };
  render(
    <WorkspaceScope kernel={kernel} active workspace="browse">
      <WorkspaceOutlet region="toolbar" getSelectedPaths={() => ['C:/A/酒店']} />
      <FileBrowserView ctx={kernel.ctx} bridge={kernel.bridge} items={[file]} onDropPaths={move} />
      <WorkspaceOutlet region="dialog" />
    </WorkspaceScope>,
  );
  document.elementFromPoint = () => screen.getByLabelText('搜索资产库');
  expect(resolveExternalDropTarget(100, 100)?.kind).toBe('archive');
  fireEvent.change(screen.getByLabelText('筛选分组'), { target: { value: '酒店' } });
  fireEvent.change(screen.getByLabelText('筛选标签'), { target: { value: '场地' } });
  drag(screen.getByText('incoming.pdf'));
  await waitFor(() =>
    expect(importer).toHaveBeenCalledWith(
      expect.objectContaining({ paths: ['C:/A/incoming.pdf'], group: '酒店', tags: ['场地'] }),
    ),
  );
  expect(move).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '加入资产库' }));
  await waitFor(() =>
    expect(importer).toHaveBeenCalledWith(
      expect.objectContaining({ paths: ['C:/A/酒店'], group: '', tags: [] }),
    ),
  );
});
function drag(el: Element, altKey = false) {
  const point = { pointerId: 1, clientX: 100, clientY: 90, buttons: 1 };
  fireEvent.pointerDown(el, { ...point, button: 0 });
  fireEvent.pointerMove(window, { ...point, clientX: 150, altKey });
  fireEvent.pointerUp(window, { ...point, clientX: 150 });
}
it('retains a hotel search and the selected file when switching from browse to project', async () => {
  const service = await setup();
  service.openPanel();
  const view = (workspace: 'browse' | 'project') => (
    <WorkspaceScope key={workspace} kernel={kernel} active workspace={workspace}>
      <WorkspaceOutlet region="dialog" />
    </WorkspaceScope>
  );
  const page = render(view('browse'));
  fireEvent.click(screen.getByRole('tab', { name: '资料库' }));
  fireEvent.doubleClick(screen.getByText('海景酒店'));
  fireEvent.change(screen.getByLabelText('搜索资产库'), { target: { value: '平面图' } });
  fireEvent.click(screen.getByText('平面图.pdf'));
  page.rerender(view('project'));
  expect(screen.getByLabelText('搜索资产库')).toHaveValue('平面图');
  expect(screen.getByRole('tab', { name: '资料库' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument();
});
it('drags from the quick panel to canvas, project subfolder and Windows without moving archive files', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const service = await setup();
  kernel.state.setWorkspaceMeta('A', 'C:/A');
  const copy = vi.fn().mockResolvedValue({ newPath: 'C:/A/平面图.pdf' });
  const native = vi.fn().mockResolvedValue(true);
  const transfer = vi.fn().mockResolvedValue({ changes: [] });
  kernel.bridge.setMockHandler('fs:tools', transfer);
  kernel.bridge.setMockHandler('fs:copy-entry', copy);
  kernel.bridge.setMockHandler('fs:drag', native);
  service.openPanel();
  render(
    <FileOperationsScope kernel={kernel}>
      <div data-drop-canvas="" data-testid="canvas">
        <div data-project-folder="C:/A/资料" data-testid="dest" />
      </div>
      <PublicArchivePanel ctx={kernel.ctx} />
    </FileOperationsScope>,
  );
  const file = screen.getByText('平面图.pdf');
  document.elementFromPoint = () => screen.getByTestId('canvas');
  drag(file);
  await waitFor(() => expect(kernel.state.getState().items.size).toBe(1));
  expect(copy).toHaveBeenCalledWith({
    sourcePath: entries[0]!.sourcePath,
    targetDir: 'C:/A',
    targetRoot: 'C:/A',
  });
  document.elementFromPoint = () => screen.getByTestId('dest');
  drag(file);
  await waitFor(() =>
    expect(copy).toHaveBeenCalledWith({
      sourcePath: entries[0]!.sourcePath,
      targetDir: 'C:/A/资料',
      targetRoot: 'C:/A',
    }),
  );
  expect(transfer).not.toHaveBeenCalled();
  expect(copy).toHaveBeenCalledTimes(2);
  drag(file, true);
  expect(native).toHaveBeenCalledWith({ paths: [entries[0]!.sourcePath] });
  expect(service.getEntries()[0]?.sourcePath).toBe(entries[0]!.sourcePath);
});
it('copies an entire hotel folder to the project before adding its local folder node', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  const service = await setup();
  kernel.state.setWorkspaceMeta('A', 'C:/A');
  const copy = vi.fn().mockResolvedValue({ newPath: 'C:/A/海景酒店' });
  kernel.bridge.setMockHandler('fs:copy-entry', copy);
  kernel.bridge.setMockHandler('fs:list-children', ({ parentPath }) => ({
    parentPath,
    entries: [],
    totalCount: 0,
    directFolderCount: 0,
    directFileCount: 0,
    totalRecursiveCount: 0,
  }));
  service.openPanel();
  render(
    <FileOperationsScope kernel={kernel}>
      <div data-drop-canvas="" data-testid="canvas" />
      <PublicArchivePanel ctx={kernel.ctx} />
    </FileOperationsScope>,
  );
  fireEvent.click(screen.getByRole('tab', { name: '资料库' }));
  document.elementFromPoint = () => screen.getByTestId('canvas');
  drag(screen.getByText('海景酒店'));
  await waitFor(() => expect(kernel.state.getState().items.size).toBe(1));
  expect(copy).toHaveBeenCalledWith({
    sourcePath: 'D:/素材/files/item-1/海景酒店',
    targetDir: 'C:/A',
    targetRoot: 'C:/A',
  });
  expect([...kernel.state.getState().items.values()][0]).toMatchObject({
    sourcePath: 'C:/A/海景酒店',
    kind: 'folder',
  });
  const node = [...kernel.state.getState().items.values()][0]!;
  expect(node.metadata.isRef).not.toBe(true);
  expect(node.metadata.externalFolderReference).not.toBe(true);
});
it('stops a multi-file folder drop when the project switches during the first copy', async () => {
  await setup();
  kernel.state.setWorkspaceMeta('A', 'C:/A');
  let finish!: (value: { newPath: string }) => void;
  const copy = vi.fn(
    () =>
      new Promise<{ newPath: string }>((resolve) => {
        finish = resolve;
      }),
  );
  kernel.bridge.setMockHandler('fs:copy-entry', copy);
  const job = applyArchiveItems(
    kernel.ctx,
    entries.slice(0, 2).map(archiveItem),
    'copy',
    'C:/A/资料',
    'C:/A',
  );
  expect(copy).toHaveBeenCalledTimes(1);
  kernel.state.setWorkspaceMeta('B', 'C:/B');
  finish({ newPath: 'C:/A/资料/平面图.pdf' });
  await expect(job).rejects.toThrow('未修改新画布');
  expect(copy).toHaveBeenCalledTimes(1);
  expect(kernel.state.getState().items.size).toBe(0);
});
it('rejects an unrelated folder and suppresses late copy commits after project switches', async () => {
  const service = await setup();
  kernel.state.setWorkspaceMeta('A', 'C:/A');
  const el = document.createElement('div');
  el.dataset.projectFolder = 'C:/AB/folder';
  expect(
    quickDropTarget(
      kernel.ctx,
      kernel.state.getDocumentEpoch(),
      vi.fn(),
    )(el, [archiveItem(entries[0]!)]),
  ).toBeUndefined();
  for (const invalid of ['C:/A/.filelane/db', 'C:/A/../B', 'C:/A/.lane/internal', 'C:/A/./.lane']) {
    el.dataset.projectFolder = invalid;
    expect(
      quickDropTarget(
        kernel.ctx,
        kernel.state.getDocumentEpoch(),
        vi.fn(),
      )(el, [archiveItem(entries[0]!)]),
    ).toBeUndefined();
  }
  const staleCopy = vi.fn();
  const destination = quickDropTarget(kernel.ctx, kernel.state.getDocumentEpoch(), staleCopy);
  el.dataset.projectFolder = 'C:/A/场地';
  const pending = destination(el, [archiveItem(entries[0]!)]);
  expect(pending).toBeDefined();
  let finish!: (value: { newPath: string }) => void;
  kernel.bridge.setMockHandler(
    'fs:copy-entry',
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const result = service.addToCurrentProject(entries[0]!, 'copy');
  kernel.state.setWorkspaceMeta('B', 'C:/B');
  pending!.copy();
  expect(staleCopy).not.toHaveBeenCalled();
  finish({ newPath: 'C:/A/平面图.pdf' });
  expect((await result).ok).toBe(false);
  expect(kernel.state.getState().items.size).toBe(0);
});

it.each(['等高流', '瀑布流', '网格', '列表'])('opens the shared protected file menu from %s and routes physical actions', async mode => {
  await setup();
  const open = vi.fn(({ path }: { path: string }) => ({ opened: true, path }));
  const reveal = vi.fn(({ path }: { path: string }) => ({ revealed: true, path }));
  const shell = vi.fn(() => { throw Error('must not prepare unrestricted shell menu'); });
  kernel.bridge.setMockHandler('fs:open-entry', open);
  kernel.bridge.setMockHandler('fs:reveal-entry', reveal);
  kernel.bridge.setMockHandler('shell:build-menu', shell);
  const Workspace = kernel.workspace.listEngines().find(e => e.id === featurePublicArchivePlugin.manifest.id)!.component;
  const view = render(<FileOperationsScope kernel={kernel}><WorkspaceScope kernel={kernel} active workspace="archive"><Workspace ctx={kernel.ctx}/></WorkspaceScope></FileOperationsScope>);
  fireEvent.click(screen.getByRole('button', {name: mode + '视图'}));
  const card = (id: string) => view.container.querySelector<HTMLElement>('[data-entry-id="' + id + '"]')!;
  await within(view.container.querySelector<HTMLElement>('.fl-vault-viewport')!).findByText('平面图');
  const context = (id: string) => { fireEvent.contextMenu(card(id), {clientX: 200, clientY: 190}); return screen.getByTestId('browser-context-menu'); };
  // Right-click on an unselected row selects precisely that row, without toggling on modifiers.
  fireEvent.click(card('b'));
  const menu = context('a');
  expect(card('a').classList.contains('is-selected')).toBe(true);
  expect(card('b').classList.contains('is-selected')).toBe(false);
  for (const action of ['delete', 'cut', 'rename', 'paste']) {
    expect(menu.querySelector<HTMLButtonElement>('[data-file-action="' + action + '"]')?.disabled).toBe(true);
  }
  expect(within(menu).queryByText('更多选项')).toBeNull();
  fireEvent.click(within(menu).getByText('默认程序打开'));
  expect(open).toHaveBeenCalledWith({path: entries[0]!.sourcePath});
  fireEvent.click(within(context('b')).getByText('在资源管理器中显示'));
  expect(reveal).toHaveBeenCalledWith({path: entries[1]!.sourcePath});
  expect(shell).not.toHaveBeenCalled();
});

it('keeps a right-clicked multiple selection and removes exactly those index records only after confirmation', async () => {
  await setup();
  const remove = vi.fn(() => ({ updated: 0, removed: 2 }));
  kernel.bridge.setMockHandler('asset-vault:batch-mutate', remove);
  const destructive = vi.fn(() => { throw Error('unexpected disk mutation'); });
  kernel.bridge.setMockHandler('asset-vault:delete-files', destructive);
  const Workspace = kernel.workspace.listEngines().find(e => e.id === featurePublicArchivePlugin.manifest.id)!.component;
  const view = render(<FileOperationsScope kernel={kernel}><WorkspaceScope kernel={kernel} active workspace="archive"><Workspace ctx={kernel.ctx}/></WorkspaceScope></FileOperationsScope>);
  await within(view.container.querySelector<HTMLElement>('.fl-vault-viewport')!).findByText('平面图');
  const card = (id: string) => view.container.querySelector<HTMLElement>('[data-entry-id="' + id + '"]')!;
  fireEvent.click(card('a')); fireEvent.click(card('b'), {ctrlKey:true});
  fireEvent.contextMenu(card('a'), {ctrlKey:true});
  let menu = screen.getByTestId('browser-context-menu');
  expect(menu.getAttribute('aria-label')).toBe('已选 2 项右键菜单');
  fireEvent.click(within(menu).getByText('从资产库移除…'));
  expect(screen.getByText('从资产库移除 2 项？')).toBeTruthy();
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', {name:'取消'}));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.contextMenu(card('b'));
  menu = screen.getByTestId('browser-context-menu');
  fireEvent.click(within(menu).getByText('从资产库移除…'));
  fireEvent.click(screen.getByRole('button', {name:'仅移除索引'}));
  await waitFor(() => expect(remove).toHaveBeenCalledWith({ids:['a','b'],removeFromVault:true}));
  expect(destructive).not.toHaveBeenCalled();
});
