import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { info, librarySettings, view, zoomSize } from './settings';
import { afterEach, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import { useState } from 'react';
import { Files } from './components/Files';
import { Host } from './components/host';
import type { Entry } from './logic/model';
import { LibraryWorkspace } from './index';
import { applyArchiveHeaders, backups } from './logic/automatic';
import { buildReadableThumbRelPath } from './logic/archive';
import { directoryListing, merge, matches, changes, join, type Library } from './logic/model';
import { parseQueryExpression } from './logic/query';

vi.mock('idb-keyval', () => ({ get: vi.fn(), set: vi.fn(async () => {}) }));

function createDesktopKernel() {
  const kernel = new FrontendKernel();
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  return kernel;
}
afterEach(() => {
  cleanup();
  librarySettings.reset();
  localStorage.clear();
  vi.clearAllMocks();
});
const file = { relPath: '资料/样本.txt', size: 100, mtimeMs: 10 };
const project = merge('D:\\库\\项目甲', {
  files: [file],
  meta: { tags: ['设计'], summary: '人工内容', projectType: '品牌' },
});
it('uses live library view and size inside a project and keeps a hidden inspector closed on selection', async () => {
  const kernel = createDesktopKernel();
  vi.mocked(get).mockResolvedValue({ libs: [{ path: 'D:/Library', name: 'Library', projects: [project] }] });
  try {
    const ui = render(<LibraryWorkspace ctx={kernel.ctx} />);
    fireEvent.click(await screen.findByText('项目甲'));
    await screen.findByText('样本.txt');
    act(() => {
      info.change(false);
      view.change('masonry');
      zoomSize.change(277);
    });
    const grid = ui.container.querySelector<HTMLElement>('.fl-fb-grid[data-view="masonry"]');
    expect(grid?.style.getPropertyValue('--tile')).toBe('277px');
    fireEvent.click(screen.getByText('样本.txt'));
    expect(info.value).toBe(false);
    expect(screen.getByLabelText('展开项目信息')).toBeInTheDocument();
    act(() => librarySettings.reset());
    expect(ui.container.querySelector('.fl-fb-grid[data-view="grid"]')).toBeInTheDocument();
    expect(screen.getByLabelText('收起项目信息')).toBeInTheDocument();
  } finally {
    cleanup();
    await kernel.dispose();
  }
});
it('drags a mixed local and archive selection without collapsing it to the inspector entry', () => {
  const kernel = createDesktopKernel();
  const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  vi.spyOn(kernel.bridge, 'toAssetUrl').mockImplementation(path => path);
  const drag = vi.fn().mockResolvedValue(true);
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_DRAG, drag);
  const report = vi.fn();
  const p = { ...project, files: [file, { ...file, relPath: '资料/归档.txt', offline: true }] };
  const selectionForArchive: {current:(()=>string[])|null} = {current:null};
  function View() {
    const [selected, select] = useState<Entry>();
    return <Host.Provider value={kernel.ctx}>
      <Files p={p} fileSelection={selectionForArchive} selected={selected} select={select} save={vi.fn()} action={vi.fn()}
        back={vi.fn()} report={report} />
    </Host.Provider>;
  }
  try {
    render(<View />);
    const first = screen.getByText('样本.txt');
    expect(selectionForArchive.current?.()).toEqual([]);
    fireEvent.click(first);
    expect(selectionForArchive.current?.()).toEqual([join(p.path,file.relPath)]);
    fireEvent.click(screen.getByText('归档.txt'), { ctrlKey: true });
    expect(selectionForArchive.current!).toThrow('提取为本地文件');
    expect(screen.getByTestId('fb-statusbar')).toHaveTextContent('已选 2 项');
    fireEvent.pointerDown(first, { button: 0, pointerId: 3, clientX: 50, clientY: 60 });
    // Alt requests the Windows drag path even while the pointer is inside the library.
    fireEvent.pointerMove(window, { buttons: 1, pointerId: 3, clientX: 80, clientY: 60, altKey: true });
    expect(drag).toHaveBeenCalledExactlyOnceWith({
      root: p.path, rels: expect.arrayContaining(['资料/样本.txt', '资料/归档.txt']), offline: true,
    });
    fireEvent.change(screen.getByLabelText('分组'), { target: { value: 'browse' } });
    fireEvent.change(screen.getByPlaceholderText('搜索文件、文件夹、标签…'), { target: { value: '样本' } });
    const folder = screen.getByText('资料');
    fireEvent.pointerDown(folder, { button: 0, pointerId: 4, clientX: 50, clientY: 60 });
    fireEvent.pointerMove(window, { buttons: 1, pointerId: 4, clientX: 76, clientY: 60, altKey: true });
    expect(drag).toHaveBeenLastCalledWith({
      root: p.path, rels: ['资料'], offline: true, folderFiles: ['资料/样本.txt', '资料/归档.txt'],
    });
  } finally {
    platform.mockRestore();
    kernel.dispose();
  }
});

it('checks changes separately from applying the new index and retains annotations', () => {
  const files = [{ ...file, size: 150 }];
  const pending = merge(project.path, { files }, project, true);
  expect(pending.checked).toContain('修改 1');
  expect(pending.files).toEqual([file]);
  expect(changes([file], [{ ...file, relPath: 'new' }])).toBe('新增 1 · 修改 0 · 删除 1');
  const updated = merge(project.path, { files }, pending);
  expect(updated).toMatchObject({ files, summary: '人工内容', tags: ['设计'], checked: '' });
  expect(join(project.path, file.relPath)).toBe('D:\\库\\项目甲\\资料\\样本.txt');
  expect(matches(updated, parseQueryExpression('tag=设计 name:样本 -废弃')!)).toBe(true);
  expect(matches(updated, parseQueryExpression('tag=设')!)).toBe(false);
});
it('preserves archived file listings and rejects escaping paths', () => {
  const archived = merge(project.path, {
    files: [],
    meta: {
      ...project,
      archive: { mode: 'archived', archiveFileName: 'a.zpaq' },
      groups: [{ files: [file, { ...file, relPath: '../private' }] }],
    },
  });
  expect(archived.files).toEqual([{ ...file, offline: true }]);
});
it('scans the selected root, saves a collection and removes only the library index', async () => {
  vi.mocked(get).mockResolvedValue(undefined);
  const kernel = createDesktopKernel();
  const scanMock = vi
    .fn()
    .mockResolvedValueOnce({ path: 'D:\\库', projects: ['项目甲'] })
    .mockResolvedValueOnce({ files: [file] });
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_SCAN, scanMock);
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await screen.findByText('就绪');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('添加项目库');
  fireEvent.change(screen.getByPlaceholderText('输入目录路径或选择文件夹'), {
    target: { value: 'D:\\库' },
  });
  click('添加并扫描');
  fireEvent.click(await screen.findByText('项目甲'));
  fireEvent.change(screen.getByPlaceholderText('搜索文件、文件夹、标签…'), {
    target: { value: '样本' },
  });
  const filters = screen.getByLabelText('筛选与集合');
  fireEvent.click(filters);
  expect(filters.closest('details')).toHaveAttribute('open');
  fireEvent.change(screen.getByLabelText('文件类型'), { target: { value: 'design' } });
  expect(filters).toHaveTextContent('筛选 · 1');
  click('清空类型和标签');
  fireEvent.keyDown(filters, { key: 'Escape' });
  expect(filters.closest('details')).not.toHaveAttribute('open');
  expect(screen.getByPlaceholderText('搜索文件、文件夹、标签…')).toHaveValue('样本');
  fireEvent.click(filters);
  click('保存集合');
  fireEvent.change(screen.getByPlaceholderText('集合名称'), { target: { value: '参考' } });
  click('保存');
  await waitFor(() =>
    expect(
      (vi.mocked(set).mock.lastCall?.[1] as { libs: Library[] })?.libs[0]?.projects[0].searches[0]
        ?.name,
    ).toBe('参考'),
  );
  expect(screen.getAllByRole('button', { name: '返回项目卡片' })).toHaveLength(1);
  fireEvent.click(screen.getByLabelText('收起项目库导航'));
  click('返回项目卡片');
  fireEvent.click(screen.getByLabelText('展开项目库导航'));
  fireEvent.click(screen.getByTitle('移除索引'));
  click('确认移除');
  expect(screen.getByText('添加第一个项目库')).toBeTruthy();
  expect(scanMock).toHaveBeenCalledTimes(2);
});
it('filters chunk artifacts, detects missing volumes and separates extracted files from new files', () => {
  const archive = {
    mode: 'archived',
    archiveFileName: '甲.zpaq',
    volumeCount: 2,
    extractedFiles: [{ relPath: file.relPath, fingerprint: '100:20' }],
  };
  const meta = { ...project, archive, groups: [{ files: [file, { ...file, relPath: '图.psd' }] }] };
  const volumes = [
    '甲_00000001.zpaq',
    '甲_00000002.zpaq',
    '甲_00000000_backup.index',
    '甲_00000000_backup.txt',
  ].map((relPath) => ({ ...file, relPath }));
  const clean = { ...file, mtimeMs: 20 },
    added = { ...file, relPath: '新增.txt' },
    modified = { ...file, relPath: '图.psd', size: 256 };
  const result = merge(project.path, { meta, files: [...volumes, clean, added, modified] });
  expect(result.files).toHaveLength(3);
  expect(result.delta).toEqual({
    added: [added],
    modified: [modified],
    clean: [clean],
    missing: false,
  });
  expect(merge(project.path, { meta, files: volumes.slice(1) }).delta?.missing).toBe(true);
});
it('requires confirmation before launching a pack job and keeps sources by default', async () => {
  vi.mocked(get).mockResolvedValue({
    libs: [{ name: '测试', path: 'D:/测试', projects: [project] }],
  });
  const kernel = createDesktopKernel();
  const archiveMock = vi.fn();
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async req =>
    req.action === 'status' ? { mode: 'local' } : archiveMock(req),
  );
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  fireEvent.click(await screen.findByText('项目甲'));
  const overview = screen.getByRole('region', { name: '项目概览' });
  expect(within(overview).getByRole('heading', { name: '项目甲' })).toBeInTheDocument();
  expect(within(overview).getByRole('button', { name: '在画布打开' })).toBeInTheDocument();
  const archive = screen.getByRole('region', { name: '归档仓' });
  const index = screen.getByRole('region', { name: '索引与缩略图' });
  expect(within(index).getByRole('button', { name: '增量更新' })).toBeInTheDocument();
  expect(within(index).getByRole('button', { name: '查看缩略图并补图' })).toBeInTheDocument();
  expect(screen.getByText('项目资料与标签').closest('details')).not.toHaveAttribute('open');
  expect(screen.getByText('AI 提取与记录').closest('details')).not.toHaveAttribute('open');
  fireEvent.click(within(archive).getByRole('button', { name: '归档' }));
  expect(screen.getByText(/校验后保留原文件/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(archiveMock).not.toHaveBeenCalled();
});

it('excludes detected conflict files from the working set and clears the warning on rescan', () => {
  const copy = { ...file, relPath: '项目甲_0001（1）.zpaq' };
  const scan = { files: [file, copy], meta: { tags: [], summary: '', projectType: '', conflicts: [copy.relPath] } };
  const item = merge(project.path, scan);
  expect(item.files).toEqual([file]);
  expect(item.checked).toContain('归档冲突');
  expect(merge(project.path, { files: [file] }, item, true).conflicts).toEqual([]);
});

it('enables updates to the original archive without moving the library or claiming cloud delivery', async () => {
  const kernel = createDesktopKernel();
  const path = 'D:/库';
  vi.mocked(get).mockResolvedValue({ libs: [{ name: '测试', path, projects: [project] }] });
  const automatic = { work: 'D:/FileLane工作区-123', tracked: 1 };
  const handler = vi.fn(async (req: Record<string, unknown>) => {
    if (req.action === 'setSyncMode') return { mode: 'auto', automatic };
    if (req.action === 'autoTick') return { ...automatic, last: 1800000000000, updated: [] };
    return { mode: 'local' };
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, handler);
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await screen.findByText('项目甲');
  fireEvent.click(screen.getByRole('button', { name: '归档冲突与同步' }));
  const dialog = within(screen.getByRole('dialog', { name: '归档冲突与同步' }));
  const enable = dialog.getByRole('button', { name: '一键开启原归档自动更新' });
  await waitFor(() => expect(enable).toBeEnabled());
  fireEvent.click(enable);
  await dialog.findByText(/上次原归档更新/);
  expect(dialog.getByText(/不能确认上传完成/)).toBeInTheDocument();
  expect(dialog.queryByRole('button', {name: '查看备份版本'})).not.toBeInTheDocument();
  expect(handler.mock.calls.map(([req]) => req.action)).toEqual(['status', 'setSyncMode', 'autoTick']);
  expect(dialog.getByRole('combobox', {name:'本机归档模式'})).toHaveValue('auto');
  kernel.dispose();
});

it('requires per-file decisions and resubmits reviewed version and fingerprints, never an old review', async () => {
  const kernel = createDesktopKernel(), path='D:/库', projectPath=project.path;
  vi.mocked(get).mockResolvedValue({libs:[{name:'测试', path, projects:[project]}]});
  const data={work:'C:/filelane-work',tracked:2};
  const both={rel:'文件.txt',status:'both',localExists:true,remoteExists:true,localSha:'local1',remoteSha:'remote1',
    localPath:'C:/work/file.txt', remotePath:'C:/review/file.txt'};
  const remote={...both,rel:'单边.txt',status:'remote',localSha:'local2',remoteSha:'remote2'};
  let stale=true, adopted=false;
  const handler=vi.fn(async (req:Record<string,unknown>)=>{
    if(req.action==='status') return {mode:'auto',automatic:data};
    if(req.action==='autoReview') return {revision:stale?'r1':'r2',base:'r0',files:[both,remote]};
    if(req.action==='autoAdopt'){
      if(stale){stale=false;throw Error('核对期间归档已改变');}
      adopted=true;return {...data,preserved:['C:/work/file.txt']};
    }
    if(req.action==='autoTick') return {...data, review:adopted?[]:[projectPath]};
    throw Error('unexpected '+req.action);
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE,handler);
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  fireEvent.click(await screen.findByRole('button',{name:'归档冲突与同步'}));
  const dlg=within(screen.getByRole('dialog',{name:'归档冲突与同步'}));
  for(const version of ['r1','r2']){
    const inspect=await dlg.findByRole('button',{name:'核对外部更新'});
    fireEvent.click(inspect);
    const accept=await dlg.findByRole('button',{name:'确认处理并恢复自动更新'});
    expect(accept).toBeDisabled();
    fireEvent.change(dlg.getByRole('combobox',{name:'文件.txt 处理方式'}),{target:{value:'local'}});
    fireEvent.click(accept);
    await waitFor(()=>expect(handler).toHaveBeenCalledWith({action:'autoAdopt',path:projectPath,rel:version,
      annotations:{'文件.txt':{choice:'local',localSha:'local1',remoteSha:'remote1'},'单边.txt':{choice:'remote',localSha:'local2',remoteSha:'remote2'}}}));
    if(version==='r1') expect(await dlg.findByText(/核对期间归档已改变/)).toBeInTheDocument();
  }
  expect(await dlg.findByText(/保留的原工作文件：C:\/work\/file.txt/)).toBeInTheDocument();
  expect(dlg.queryByRole('button',{name:'核对外部更新'})).not.toBeInTheDocument();
  kernel.dispose();
});

it('does not offer write activation on a read-only replica', async()=>{
  const kernel=createDesktopKernel(),path='D:/库';
  vi.mocked(get).mockResolvedValue({libs:[{name:'测试',path,projects:[project]}]});
  const handler=vi.fn(async()=>({mode:'replica'}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE,handler);
  render(<LibraryWorkspace ctx={kernel.ctx}/>);
  await screen.findByText('项目甲');
  fireEvent.click(screen.getByRole('button',{name:'归档冲突与同步'}));
  const dlg=within(screen.getByRole('dialog',{name:'归档冲突与同步'}));
  await waitFor(()=>expect(dlg.getByRole('combobox',{name:'本机归档模式'})).toHaveValue('replica'));
  expect(dlg.getByRole('button',{name:'一键开启原归档自动更新'})).toBeDisabled();
  expect(dlg.getByRole('option',{name:'同步主机 · 自动增量更新原归档'})).toBeDisabled();
  expect(handler).toHaveBeenCalledTimes(1);
  kernel.dispose();
});

it('opens 本地编辑 and previews the same checked-out file outside the sync root', async () => {
  const kernel = createDesktopKernel(), path='D:/库', working='C:/work/项目甲/资料/样本.txt';
  vi.mocked(get).mockResolvedValue({libs:[{name:'库',path,projects:[project]}]});
  const automatic={work:'C:/work', tracked:1};
  const handler=vi.fn(async(req:Record<string,unknown>)=>{
    if(req.action==='status') return {mode:'auto',automatic};
    if(req.action==='autoTick') return automatic;
    if(req.action==='autoEdit' || req.action==='autoPreview') return {path:working};
    if(req.action==='snippet') return null;
    throw Error('unexpected '+req.action);
  });
  const open=vi.fn(async (req: {path:string})=>({opened:true,path:req.path}));
  const quick=vi.fn(async()=>({opened:true,windowLabel:'quicklook'}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE,handler);
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_OPEN_ENTRY,open);
  kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_OPEN_QUICKLOOK,quick);
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  const card=await screen.findByText('项目甲');
  fireEvent.doubleClick(card);
  fireEvent.click(await screen.findByText('样本.txt'));
  fireEvent.click(await screen.findByRole('button',{name:'本地编辑'}));
  await waitFor(()=>expect(open).toHaveBeenCalledExactlyOnceWith({path:working}));
  expect(handler).toHaveBeenCalledWith({action:'autoEdit',path:project.path,rel:file.relPath});
  fireEvent.click(screen.getByRole('button',{name:'Quick Look 预览'}));
  await waitFor(()=>expect(quick).toHaveBeenCalledWith({item:expect.objectContaining({sourcePath:working})}));
  expect(handler).toHaveBeenCalledWith({action:'autoPreview',path:project.path,rel:file.relPath});
  kernel.dispose();
});

it('applies confirmed archive headers only to the published project without enumerating any file', () => {
  const path='D:/库', original=[{name:'测试',path,projects:[project]}];
  const entry={archiveFileName:'项目甲.zpaq',mode:'archived',volumeCount:3,versions:2,archiveBytes:45};
  const headers={ [project.path.toUpperCase().replaceAll('\\','/')]:entry };
  const next=applyArchiveHeaders(original,path,headers);
  expect(next[0].projects[0].archiveInfo).toEqual(entry);
  expect(next[0].projects[0].files).toBe(project.files);
  expect(applyArchiveHeaders(original,'D:/other',headers)).toBe(original);
  expect(applyArchiveHeaders(original,path,{})).toBe(original);
});

it('resumes automatic backups after a disconnected start and stops polling on removal', async () => {
  const kernel = createDesktopKernel();
  const path = 'D:/库';
  const automatic = { work: 'D:/work', tracked: 1 };
  localStorage.setItem('filelane.library.auto.v1', JSON.stringify([path]));
  const handler = vi.fn(async (req: Record<string, unknown>) =>
    req.action === 'status' ? {mode:'auto', automatic} : automatic
  ).mockRejectedValueOnce(Error('offline'));
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, handler);
  vi.useFakeTimers();
  const stop = backups(kernel.ctx).start();
  try {
    await vi.advanceTimersByTimeAsync(30000);
    expect(handler.mock.calls.map(([req]) => req.action)).toEqual(['status','status','autoTick']);
    await vi.advanceTimersByTimeAsync(30000);
    expect(handler).toHaveBeenCalledTimes(4);
    backups(kernel.ctx).configure(path);
    await vi.advanceTimersByTimeAsync(60000);
    expect(handler).toHaveBeenCalledTimes(4);
    expect(get).not.toHaveBeenCalled();
  } finally {
    stop();
    vi.useRealTimers();
    kernel.dispose();
  }
});

it('compares conflicts explicitly and isolates only selected identical copies outside the library', async () => {
  const kernel = createDesktopKernel();
  const path = 'D:/库';
  vi.mocked(get).mockResolvedValue({ libs: [{ name: '测试', path, projects: [project] }] });
  const base = { project: '项目甲', original: '项目甲.zpaq', bytes: 42 };
  const same = { ...base, rel: '项目甲 (1).zpaq', status: 'identical', digest: 'abc' };
  const other = { ...base, rel: '项目甲 (2).zpaq', status: 'different' };
  const isolate = vi.fn().mockResolvedValue({ moved: [same], path: 'D:/隔离/001', errors: [] });
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_SCAN, async () => ({ files: [file] }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_PICK_DIRECTORY, async () => ({ path: 'D:/隔离' }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async (req) => {
    if (req.action === 'status') return { mode: 'local' };
    if (req.action === 'setSyncMode') return { mode: req.syncMode };
    if (req.action === 'isolateConflicts') return isolate(req);
    const rows = req.action === 'scanConflicts' ? [{ ...base, rel: same.rel, status: 'pending' }] : [same, other];
    return { rows, projects: 1, errors: [] };
  });
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await screen.findByText('项目甲');
  fireEvent.click(screen.getByRole('button', { name: '归档冲突与同步' }));
  const dialog = within(screen.getByRole('dialog', { name: '归档冲突与同步' }));
  const role = dialog.getByRole('combobox', { name: '本机归档模式' });
  await waitFor(() => expect(role).toHaveValue('local'));
  fireEvent.change(role, { target: { value: 'replica' } });
  await waitFor(() => expect(role).toHaveValue('replica'));
  fireEvent.click(dialog.getByText('扫描整库冲突'));
  expect(await dialog.findByRole('checkbox')).toBeDisabled();
  fireEvent.click(dialog.getByText('比对 SHA-256'));
  await dialog.findByText(/内容不同，保留核对/);
  expect(dialog.queryByText('选择全部相同副本')).toBeNull();
  fireEvent.change(role, { target: { value: 'primary' } });
  fireEvent.click(await dialog.findByText('选择全部相同副本'));
  expect(dialog.getAllByRole('checkbox')[1]).toBeDisabled();
  fireEvent.click(dialog.getByText('选择隔离目录'));
  const confirm = await dialog.findByText(/确认隔离 1 项/);
  expect(isolate).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await dialog.findByText(/已隔离 1 项/);
  expect(isolate).toHaveBeenCalledWith({
    action: 'isolateConflicts', path, destination: 'D:/隔离',
    selection: [{ project: base.project, original: base.original, rel: same.rel, digest: 'abc' }],
  });
  expect(dialog.getByText(/内容不同，保留核对/)).toBeTruthy();
  kernel.dispose();
});

it('restores portable organization and reuses unchanged file entries', () => {
  const notes = {
    summary: '自定义',
    tags: ['外带'],
    projectType: '项目',
    fileTags: { [file.relPath]: ['样本'] },
    searches: [{ name: '检索', query: '样本', category: '', tag: '' }],
  };
  const loaded = merge(project.path, { files: [file], meta: { ...notes, annotations: notes } });
  expect(loaded).toMatchObject(notes);
  expect(merge(project.path, { files: [{ ...file }] }, loaded).files).toBe(loaded.files);
});
it('reports deletions only when the archive keeps its originals', () => {
  const volume = { ...file, relPath: 'A.zpaq' };
  const scan = (sourceDisposal: string) =>
    merge(project.path, {
      files: [volume],
      meta: {
        ...project,
        archive: { mode: 'archived', archiveFileName: 'A.zpaq', sourceDisposal },
        groups: [{ files: [file] }],
      },
    });
  expect(scan('keep').checked).toContain('删除 1');
  expect(scan('recycle').checked).toBe('');
});
it('runs unarchived projects in list order and retries only failures', async () => {
  const projects = ['B', 'A', 'C'].map((name) => ({
    ...project,
    name,
    path: 'D:/test/' + name,
    archive: name === 'C' ? 'C.zpaq' : undefined,
  }));
  vi.mocked(get).mockResolvedValue({ libs: [{ name: '测试', path: 'D:/test', projects }] });
  const kernel = createDesktopKernel();
  const requests: string[] = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_SCAN, async () => ({ files: [file] }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async (req) => {
    if (req.action === 'status') return { mode: 'local' };
    requests.push(String(req.path));
    if (requests.length === 1) throw new Error('校验失败');
    return { message: '完成' };
  });
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await screen.findByText('A');
  for (const name of ['多选', '全选结果', '归档', '确认归档'])
    fireEvent.click(screen.getByRole('button', { name }));
  fireEvent.click(await screen.findByText('重试未完成项'));
  expect(requests).toEqual(['D:/test/A', 'D:/test/B']);
  fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
  await waitFor(() => expect(requests).toEqual(['D:/test/A', 'D:/test/B', 'D:/test/A']));
});

it('lists archived and live directories with exact path boundaries', () => {
  const entries = [
    file,
    { ...file, relPath: '资料/图/01.jpg', offline: true },
    { ...file, relPath: '资料库/other.txt' },
  ];
  const listing = directoryListing(entries, '资料');
  expect(listing.files).toEqual([file]);
  expect(listing.folders).toEqual([['图', { count: 1, bytes: 100, offline: true }]]);
  expect(directoryListing(entries, '资料/图').files).toEqual([entries[1]]);
});

it('manages zpaqfranz, WinFsp, and mirror prefix lazily via 工具管理 dialog', async () => {
  const baseSnapshot = {
    zpaq: {
      installed: false,
      source: 'none',
      path: null,
      version: null,
      minimumVersion: '65.11',
      versionOk: false,
      supportsChunks: false,
      managedPath: 'C:\\Users\\test\\AppData\\Local\\FileLane\\tools\\zpaqfranz.exe',
      customPath: null,
      homepage: 'https://github.com/fcorbelli/zpaqfranz/releases',
    },
    winfsp: {
      installed: false,
      path: null,
      version: null,
      homepage: 'https://winfsp.dev/rel/',
    },
    settings: {
      mirrorPrefix: '',
      customZpaqPath: null,
    },
    activeMounts: [],
  };

  vi.mocked(get).mockResolvedValue(undefined);
  const kernel = createDesktopKernel();
  const toolsMock = vi.fn(async (req: Record<string, unknown>) => {
    if (req.action === 'status') return baseSnapshot;
    if (req.action === 'installZpaq') {
      kernel.ctx.emit(IPC_EVENTS.LIBRARY_PROGRESS, {
        message: '正在下载 zpaqfranz 50%',
        snapshot: null,
      });
      return {
        ...baseSnapshot,
        zpaq: {
          ...baseSnapshot.zpaq,
          installed: true,
          source: 'managed',
          path: baseSnapshot.zpaq.managedPath,
          version: '65.24z',
          versionOk: true,
          supportsChunks: true,
        },
        message: 'zpaqfranz 安装完成',
      };
    }
    if (req.action === 'installWinFsp') {
      return {
        ...baseSnapshot,
        winfsp: {
          ...baseSnapshot.winfsp,
          installed: true,
          path: 'C:\\Program Files (x86)\\WinFsp\\bin\\winfsp-x64.dll',
          version: '2.0.23075',
        },
        message: 'WinFsp 安装完成',
      };
    }
    if (req.action === 'saveSettings') {
      return {
        ...baseSnapshot,
        settings: {
          mirrorPrefix: String(req.mirrorPrefix ?? ''),
          customZpaqPath: null,
        },
        message: '已保存工具设置',
      };
    }
    return {};
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_TOOLS, toolsMock);

  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await screen.findByText('就绪');
  // Lazily loaded: no library:tools call on initial mount.
  expect(toolsMock).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '工具管理' }));
  await screen.findByText('zpaqfranz（压缩与归档引擎）');
  expect(screen.getByText('WinFsp（只读虚拟盘挂载驱动）')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '一键下载安装' }));
  await screen.findByText('已就绪');

  fireEvent.click(screen.getByRole('button', { name: '下载并启动安装器' }));
  await screen.findByText('已安装');

  fireEvent.click(screen.getByRole('tab', { name: '路径与镜像' }));
  fireEvent.change(screen.getByPlaceholderText('例如：https://ghfast.top/，留空直连 GitHub'), {
    target: { value: 'https://ghfast.top/' },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存镜像设置' }));
  await waitFor(() => {
    expect(toolsMock).toHaveBeenCalledWith({
      action: 'saveSettings',
      mirrorPrefix: 'https://ghfast.top/',
    });
  });
});

it('requires itemized review and double confirmation for permanent delete and renders Progress Center steps', async () => {
  const archivedProject = merge('D:/库/项目乙', {
    files: [
      { relPath: '项目乙.zpaq', size: 512, mtimeMs: 10 },
      { relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10 },
      { relPath: '海报/新草稿.psd', size: 1024, mtimeMs: 20 },
    ],
    meta: {
      tags: [],
      summary: '',
      projectType: '',
      archive: {
        mode: 'archived',
        archiveFileName: '项目乙.zpaq',
        versions: 2,
        volumeCount: 1,
      },
      groups: [{ files: [{ relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10 }] }],
    },
  });

  vi.mocked(get).mockResolvedValue({
    libs: [{ name: '测试库', path: 'D:/库', projects: [archivedProject] }],
  });

  const kernel = createDesktopKernel();
  let reclaimPayload: Record<string, unknown> | undefined;
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_SCAN, async () => ({
    files: [
      { relPath: '项目乙.zpaq', size: 512, mtimeMs: 10 },
      { relPath: '海报/新草稿.psd', size: 1024, mtimeMs: 20 },
    ],
    meta: {
      archive: {
        mode: 'archived',
        archiveFileName: '项目乙.zpaq',
        versions: 2,
        volumeCount: 1,
      },
      groups: [{ files: [{ relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10 }] }],
    },
  }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async (req) => {
    if (req.action === 'plan') {
      return {
        action: 'reclaim',
        active: true,
        archiveFileName: '项目乙.zpaq',
        versions: 2,
        mounted: false,
        catalogOutOfSync: false,
        hasFolioMeta: false,
        folioMigrated: false,
        added: [{ relPath: '海报/新草稿.psd', size: 1024, mtimeMs: 20, state: 'added' }],
        modified: [],
        synced: [{ relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10, state: 'synced' }],
        vaultOnlyCount: 0,
        removedCandidates: [],
        caseCollisions: [],
        deletable: [{ relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10, state: 'synced' }],
        deletableBytes: 2048,
        protected: [{ relPath: '海报/新草稿.psd', size: 1024, mtimeMs: 20, state: 'added' }],
        protectedBytes: 1024,
      };
    }
    if (req.action === 'reclaim') {
      reclaimPayload = req;
      return {
        message: '已安全永久删除 1 个已同步副本，严格保护 1 个新增/已修改文件',
        reclaimedCount: 1,
        protectedCount: 1,
        skippedCount: 0,
        snapshot: {
          taskId: 'wf_reclaim_1',
          workflow: 'reclaim',
          title: '释放本地空间（永久删除）',
          projectName: '项目乙',
          projectPath: 'D:/库/项目乙',
          status: 'succeeded',
          message: '已安全永久删除 1 个已同步副本，严格保护 1 个新增/已修改文件',
          currentStep: 3,
          steps: [
            { id: 'verify', label: '校验归档包完整性与挂载状态', status: 'done', detail: '' },
            { id: 'hash', label: '逐文件核对 SHA-256 内容一致性', status: 'done', detail: '' },
            { id: 'delete', label: '删前复核并执行永久删除', status: 'done', detail: '' },
            { id: 'finalize', label: '核实磁盘状态、清理空目录并刷新索引', status: 'done', detail: '' },
          ],
          counts: {
            total: 1,
            processed: 1,
            protected: 1,
            reclaimed: 1,
            skipped: 0,
            conflicts: 0,
          },
          issues: [
            { kind: 'protected', path: '海报/新草稿.psd', message: '本地新增文件（未归档），已严格保护跳过' },
          ],
          nextAction: {
            message: '已严格保护 1 个本地新增/已修改文件；可点「提交增量版本」将其归档',
            action: 'append',
            label: '提交增量版本',
          },
          updatedAt: Date.now(),
        },
      };
    }
    return { message: '完成' };
  });

  render(<LibraryWorkspace ctx={kernel.ctx} />);
  fireEvent.click((await screen.findAllByText('项目乙'))[0]);
  fireEvent.click(await screen.findByRole('button', { name: '释放本地空间' }));

  // Switch to permanent delete -> must show itemized list & keep confirm disabled until checked!
  const modeSelect = await screen.findByLabelText('删除方式');
  fireEvent.change(modeSelect, { target: { value: 'permanent' } });
  expect(await screen.findByText(/极高危操作：永久删除清单核对/)).toBeTruthy();
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain('海报/定稿.psd');
  expect(dialog.textContent).toContain('海报/新草稿.psd');

  const dangerConfirm = screen.getByRole('button', { name: /确认永久删除/ });
  expect((dangerConfirm as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(
    screen.getByLabelText(/我已逐条核对以上永久删除清单/),
  );
  expect((dangerConfirm as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(dangerConfirm);

  await waitFor(() => expect(reclaimPayload?.permanent).toBe(true));
  expect(reclaimPayload?.confirmedPermanent).toBe(true);
  // Dedicated Progress Center opens and displays steps + protected count + next-step CTA!
  expect(await screen.findByText('项目库进度与操作中心')).toBeTruthy();
  expect(screen.getByText('严格保护未动 1')).toBeTruthy();
  expect(screen.getByText(/已严格保护 1 个本地新增\/已修改文件/)).toBeTruthy();
});

it('supports library-wide batch unlock for migration via 防删锁与迁移 dialog', async () => {
  const lockedProject = merge('D:/库/项目丙', {
    files: [{ relPath: '项目丙.zpaq', size: 512, mtimeMs: 10 }],
    meta: {
      tags: [],
      summary: '',
      projectType: '',
      archive: {
        mode: 'archived',
        archiveFileName: '项目丙.zpaq',
        versions: 1,
        volumeCount: 1,
        protectedLock: true,
      },
      groups: [{ files: [{ relPath: '海报.psd', size: 2048, mtimeMs: 10 }] }],
    },
  });
  vi.mocked(get).mockResolvedValue({
    libs: [{ name: '设计归档库', path: 'D:/库', projects: [lockedProject] }],
  });

  const kernel = createDesktopKernel();
  const calls: Record<string, unknown>[] = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async (req) => {
    calls.push(req);
    return {
      processedProjects: 1, skippedProjects: 0, projectLockStates: { [lockedProject.path]: false },
      message: '已完成整库解锁：1 个归档项目共解锁 1 个分卷文件，现在可安全迁移整个项目库',
    };
  });

  render(<LibraryWorkspace ctx={kernel.ctx} />);
  expect(await screen.findByText(/已归档锁定/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '防删锁与迁移' }));
  fireEvent.click(await screen.findByRole('button', { name: /整库批量解锁/ }));
  fireEvent.click(await screen.findByRole('button', { name: '确认整库批量解锁' }));

  await waitFor(() =>
    expect(calls).toContainEqual(
      expect.objectContaining({ action: 'unlockLibrary', path: 'D:/库' }),
    ),
  );
  expect((await screen.findAllByText(/已完成整库解锁/)).length).toBeGreaterThan(0);
  expect(screen.queryByText(/已归档锁定/)).toBeNull();
  expect(kernel.tasks.getSnapshot()).toContainEqual(expect.objectContaining({ title: '整库批量解锁', status: 'completed' }));
});

it('does not mark failed projects as locked when batch lockLibrary fails or partially succeeds', async () => {
  const projA = merge('D:/库/项目甲', {
    files: [{ relPath: '项目甲.zpaq', size: 512, mtimeMs: 10 }],
    meta: {
      tags: [],
      summary: '',
      projectType: '',
      archive: {
        mode: 'archived',
        archiveFileName: '项目甲.zpaq',
        versions: 1,
        volumeCount: 1,
        protectedLock: false,
      },
      groups: [{ files: [{ relPath: '图1.psd', size: 1024, mtimeMs: 10 }] }],
    },
  });
  const projB = merge('D:/库/项目乙', {
    files: [{ relPath: '项目乙.zpaq', size: 512, mtimeMs: 10 }],
    meta: {
      tags: [],
      summary: '',
      projectType: '',
      archive: {
        mode: 'archived',
        archiveFileName: '项目乙.zpaq',
        versions: 1,
        volumeCount: 1,
        protectedLock: false,
      },
      groups: [{ files: [{ relPath: '图2.psd', size: 1024, mtimeMs: 10 }] }],
    },
  });
  vi.mocked(get).mockResolvedValue({
    libs: [{ name: '同步归档库', path: 'D:/库', projects: [projA, projB] }],
  });

  const kernel = createDesktopKernel();
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async () => ({
    message: '整库上锁失败：2 个项目未能设置 NTFS 防删锁（请查看下方明细）',
    processedProjects: 0,
    processedFiles: 0,
    skippedProjects: 2,
    projectLockStates: {
      'D:/库/项目甲': false,
      'D:/库/项目乙': false,
    },
  }));

  render(<LibraryWorkspace ctx={kernel.ctx} />);
  expect(await screen.findByText('项目甲')).toBeTruthy();
  expect(screen.queryByText(/已归档锁定/)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '防删锁与迁移' }));
  fireEvent.click(await screen.findByRole('button', { name: /整库批量上锁/ }));
  fireEvent.click(await screen.findByRole('button', { name: '确认整库批量上锁' }));

  expect((await screen.findAllByText(/整库上锁失败/)).length).toBeGreaterThan(0);
  expect(kernel.tasks.getSnapshot()).toContainEqual(
    expect.objectContaining({ title: '整库批量上锁', status: 'failed' }),
  );
  expect(screen.getByText('已中止')).toBeTruthy();
  // Cards MUST NOT falsely flip to locked when lockLibrary failed!
  expect(screen.queryByText(/已归档锁定/)).toBeNull();
});

it('replaces the elevation prompt with live progress and closes a rejected batch task', async () => {
  vi.mocked(get).mockResolvedValue({
    libs: [{ name: '设计归档库', path: 'D:/库', projects: [project] }],
  });
  const kernel = createDesktopKernel();
  let rejectRequest!: (error: Error) => void;
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async () =>
    new Promise<never>((_, reject) => { rejectRequest = reject; }),
  );
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  fireEvent.click(await screen.findByRole('button', { name: '防删锁与迁移' }));
  fireEvent.click(await screen.findByRole('button', { name: /整库批量上锁/ }));
  fireEvent.click(await screen.findByRole('button', { name: '确认整库批量上锁' }));
  await screen.findByText('正在处理整库归档锁…');
  const progress = (message: string) => kernel.ctx.emit(IPC_EVENTS.LIBRARY_PROGRESS, {
    message,
    snapshot: {
      workflow: 'lockLibrary', taskId: 'lock', title: '整库批量上锁', status: 'running',
      projectName: '设计归档库', projectPath: 'D:/库', message, updatedAt: Date.now(),
      steps: [], currentStep: 0, issues: [],
      counts: { total: 1, processed: 0, skipped: 0, protected: 0, reclaimed: 0, conflicts: 0 },
    },
  });
  progress('正在请求管理员授权');
  await screen.findByText('正在请求管理员授权', { selector: '.lib-wf-summary' });
  progress('管理员进程正在上锁 (1/1)：项目甲 · 已用 1 秒');
  await screen.findByText(/管理员进程正在上锁/, { selector: '.lib-wf-summary' });
  expect(screen.queryByText(/正在请求管理员授权/)).toBeNull();
  rejectRequest(new Error('管理员进程异常退出'));
  await screen.findByText('已中止');
  expect(screen.getByText('进行中 (0)')).toBeTruthy();
  expect(screen.getByText(/管理员进程异常退出/, { selector: '.lib-wf-summary' })).toBeTruthy();
  expect(kernel.tasks.getSnapshot()).toContainEqual(
    expect.objectContaining({ title: '整库批量上锁', status: 'failed' }),
  );
});


function archiveFixture(name: string, locked: boolean) {
  const archiveFileName = name + '.zpaq';
  return merge('D:/库/' + name, {
    files: [{ relPath: archiveFileName, size: 512, mtimeMs: 10 }],
    meta: { tags: [], summary: '', projectType: '',
      archive: { mode: 'archived', archiveFileName, protectedLock: locked, volumeCount: 1, versions: 1 },
      groups: [{ files: [file] }],
    },
  });
}
async function startUnlock() {
  fireEvent.click(await screen.findByRole('button', { name: '防删锁与迁移' }));
  fireEvent.click(await screen.findByRole('button', { name: /整库批量解锁/ }));
  fireEvent.click(await screen.findByRole('button', { name: '确认整库批量解锁' }));
}

it('does not trust a success message alone: checks disk, preserves last flag if unavailable, and offers retry', async () => {
  const item = archiveFixture('项目旧', true);
  vi.mocked(get).mockResolvedValue({ libs: [{ name: '库', path: 'D:/库', projects: [item] }] });
  const kernel = createDesktopKernel();
  const invoke = vi.fn(async (req: Record<string, unknown>) => {
    if (req.action === 'lockStatus') throw new Error('无法读取');
    return { message: '已完成整库解锁' };
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, invoke);
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await startUnlock();
  await screen.findByText('未全部完成');
  await waitFor(() => expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ action: 'lockStatus', path: item.path })));
  expect(screen.getByText(/已归档锁定/)).toBeTruthy();
  expect(screen.queryByText('已完成整库解锁')).toBeNull();
  expect(kernel.tasks.getSnapshot()).toContainEqual(expect.objectContaining({ title: '整库批量解锁', status: 'failed' }));
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByRole('button', { name: '确认整库批量解锁' })).toBeTruthy();
});

it('retains partial and unknown lock states after a resolved batch and scopes the update to its library', async () => {
  const [a, b, c] = ['项目甲', '项目乙', '项目丙'].map(n => archiveFixture(n, true));
  const d = { ...a, name: '另一项目', path: 'D:/另一库/项目甲' };
  vi.mocked(get).mockResolvedValue({ libs: [{ name: '库', path: 'D:/库', projects: [a,b,c] },
    { name: '其他库', path: 'D:/另一库', projects: [d] }] });
  const kernel = createDesktopKernel();
  const base = { supported: true, locked: false, lockedCount: 0, totalCount: 1 };
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async () => ({
    message: '整库解锁部分完成', processedProjects: 1, skippedProjects: 2,
    projectLockStates: { [a.path]: false, [b.path]: false, [d.path]: false },
    projectLockStatuses: {
      [b.path]: { ...base, partial: true, reason: '仍有目录锁' },
      [c.path]: { ...base, partial: false, unknown: true, reason: '未能读取目录权限' },
    },
  }));
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  fireEvent.click(await screen.findByRole('button', { name: '防删锁与迁移' }));
  fireEvent.click((await screen.findAllByRole('button', { name: /整库批量解锁/ }))[0]);
  fireEvent.click(await screen.findByRole('button', { name: '确认整库批量解锁' }));
  await screen.findByText(/已归档 · 部分锁定/);
  expect(screen.getByText(/已归档 · 锁状态待核验/)).toBeTruthy();
  expect(screen.getByText('未全部完成')).toBeTruthy();
  expect(screen.getByText('进行中 (0)')).toBeTruthy();
  expect(kernel.tasks.getSnapshot()).toContainEqual(expect.objectContaining({ title: '整库批量解锁', status: 'failed' }));
  fireEvent.click(screen.getByText('项目乙'));
  expect(await screen.findByText(/防删锁只部分生效/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '解除防删锁' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '开启防删锁' })).toBeTruthy();
  await waitFor(() => {
    const saved = vi.mocked(set).mock.calls.map(call => call[1] as {libs?:Library[]}).reverse().find(val => val?.libs);
    expect(saved?.libs?.[1].projects[0].archiveInfo?.protectedLock).toBe(true);
  });
});

it('shows an empty library as no work, not a completed lock task', async () => {
  vi.mocked(get).mockResolvedValue({ libs: [{ name: '库', path: 'D:/库', projects: [] }] });
  const kernel = createDesktopKernel();
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async () => ({
    processedProjects: 0, skippedProjects: 0, projectLockStates: {}, message: '完成',
  }));
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await startUnlock();
  expect(await screen.findByText('未全部完成')).toBeTruthy();
  expect(screen.getByText('未找到可处理的归档项目。', { selector: '.lib-wf-summary' })).toBeTruthy();
  expect(kernel.tasks.getSnapshot()).toContainEqual(expect.objectContaining({ title: '整库批量解锁', status: 'cancelled' }));
});

it('rejects a single unlock without verified evidence and refreshes the actual partial state', async () => {
  const item = archiveFixture('项目丙', true);
  vi.mocked(get).mockResolvedValue({ libs: [{ name: '库', path: 'D:/库', projects: [item] }] });
  const kernel = createDesktopKernel();
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async req => req.action === 'lockStatus'
    ? { lockStatus: { supported: true, unknown: false, partial: true, locked: false, lockedCount: 0,
      totalCount: 1, reason: '目录上的防删锁仍然存在' } }
    : { message: '已解锁' });
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  fireEvent.click(await screen.findByText('项目丙'));
  fireEvent.click(await screen.findByRole('button', { name: '解除防删锁' }));
  fireEvent.click(await screen.findByRole('button', { name: '确认解除防删锁' }));
  expect(await screen.findByText(/防删锁只部分生效/)).toBeTruthy();
  expect(screen.getByText('已中止')).toBeTruthy();
  expect(screen.getByText('进行中 (0)')).toBeTruthy();
  expect(kernel.tasks.getSnapshot()).toContainEqual(expect.objectContaining({ title: '解除防删锁', status: 'failed' }));
});

it('aligns .filelane/thumbs long-path truncation budget with Rust backend', () => {
  const projectPath = 'D:/' + 'a'.repeat(150);
  const rel = '海报/主视觉/' + '设计定稿_'.repeat(10) + 'KV.psd';
  const key = '0123456789abcdef01234567';
  const fl = buildReadableThumbRelPath(rel, key, 'jpg', projectPath, '.filelane/thumbs');
  const folio = buildReadableThumbRelPath(rel, key, 'jpg', projectPath, '.folio-meta/thumbs');
  expect(fl.length).toBeLessThanOrEqual(235 - (projectPath.length + '/.filelane/thumbs/'.length));
  expect(folio.length).toBeLessThanOrEqual(
    235 - (projectPath.length + '/.folio-meta/thumbs/'.length),
  );
  expect(fl.endsWith('__01234567.jpg')).toBe(true);
});
