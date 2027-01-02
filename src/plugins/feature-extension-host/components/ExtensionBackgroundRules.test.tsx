import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { WorkspaceScope, EmbeddedWorkspace } from '@core/shell/WorkspaceScope';
import { WorkspaceFrame } from '@core/shell/WorkspaceFrame';
import { TaskPanel } from '@core/shell/TaskPanel';
import type { FileBrowserItem } from '@core/file-browser';
import type { ExtensionBackgroundJob, ExtensionRecord } from '@shared/extensionHost';
import { IPC_COMMANDS } from '@shared/protocol';
import { featureExtensionHost } from '../index';

function record(id: string, label: string, extensions: string[], protocolVersion: 1 | 2 = 2): ExtensionRecord {
  return { manifest: { schemaVersion: 1, id, name: id, version: '1.0.0',
    worker: { entry: 'worker.exe', protocolVersion },
    capabilities: [{ kind: 'background', id: 'observe', label, extensions }] },
    enabled: true, active: true };
}
function job(id: string, label: string): ExtensionBackgroundJob {
  return { extensionId: id, capabilityId: 'observe', label, paths: [],
    trigger: 'manual', intervalSeconds: 60, enabled: false, running: false };
}
const item = (path: string, overrides: Partial<FileBrowserItem> = {}): FileBrowserItem => ({
  id: path, path, name: path.split('/').at(-1)!, mtimeMs: 1, size: 8,
  isDir: false, ext: path.split('.').at(-1)!, category: 'other', ...overrides,
});

async function boot() {
  const kernel = new FrontendKernel();
  kernel.registerPlugin(featureExtensionHost);
  const records = [record('text.lens', '文本统计规则', ['txt']), record('image.lens','图片检查规则',['png']),
    record('old.worker','旧协议规则',[],1)];
  let jobs = [job('text.lens','文本统计规则'), job('image.lens','图片检查规则')];
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST, () => ({ extensions: records }));
  const list = vi.fn(() => ({jobs}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST_BACKGROUND, list);
  const configure = vi.fn((req: { id: string; capabilityId?: string; paths: string[]; enabled: boolean; intervalSeconds: number; trigger: 'manual' | 'interval' | 'on_change' }) => {
    const row = jobs.find(j => j.extensionId === req.id)!;
    const next = {...row,paths:req.paths,enabled:req.enabled,trigger:req.trigger,intervalSeconds:req.intervalSeconds};
    jobs = jobs.map(j => j === row ? next : j);
    return next;
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CONFIGURE_BACKGROUND, configure);
  const run = vi.fn((req: {id: string; requestId?: string}) => {
    const row = jobs.find(j => j.extensionId === req.id)!;
    const next = {...row,lastReport:{fields:[{label:'已检查文件',value:1}]}};
    jobs = jobs.map(j => j === row ? next : j);
    return Promise.resolve(next);
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_BACKGROUND, run);
  await kernel.boot({loadConfig:false});
  vi.spyOn(kernel.bridge,'isTauri').mockReturnValue(true);
  await waitFor(() => expect(kernel.ctx.extensionHost?.getSnapshot().loaded).toBe(true));
  return {kernel,list,configure,run};
}
afterEach(cleanup);

function openExtensionTasks(view: ReturnType<typeof render>) {
  fireEvent.click(view.getByRole('button',{name:/^任务/}));
  fireEvent.click(view.getByRole('button',{name:'扩展任务'}));
}

it('opens one workspace task panel on demand, validates whole selections for distinct capabilities without auto-run', async () => {
  const {kernel,list,configure,run} = await boot();
  let current: FileBrowserItem[] = [item('D:/fixture/a.txt'),item('D:/fixture/b.png')];
  const draw = () => <WorkspaceScope kernel={kernel} workspace="browse" active>
    <WorkspaceFrame layout="browser" toolbar={<span>浏览操作</span>} center={<span>浏览文件区</span>} status={<span>状态</span>}
      getSelectedItems={() => current} />
  </WorkspaceScope>;
  try {
    const view = render(draw());
    expect(view.getByText('浏览文件区')).toBeTruthy();
    expect(view.getAllByTestId('task-panel')).toHaveLength(1);
    expect(list).not.toHaveBeenCalled();
    openExtensionTasks(view);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    expect(run).not.toHaveBeenCalled();
    expect(configure).not.toHaveBeenCalled();
    expect(view.queryByText('旧协议规则')).toBeNull();
    fireEvent.click(await view.findByText('文本统计规则',{selector:'summary strong'}));
    const rule = view.getByRole('region',{name:'文本统计规则'});
    fireEvent.click(within(rule).getByRole('button',{name:'追加当前选区'}));
    expect(within(rule).getByRole('alert')).toHaveTextContent('完整选区不可用');
    expect(within(rule).queryByText('D:/fixture/a.txt')).toBeNull();
    current = [item('D:/fixture/a.txt')];
    fireEvent.click(within(rule).getByRole('button',{name:'追加当前选区'}));
    expect(within(rule).getByText('D:/fixture/a.txt')).toBeTruthy();
    expect(configure).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    current = [item('D:/fixture/c.txt',{offline:true})];
    fireEvent.click(within(rule).getByRole('button',{name:'用当前选区替换'}));
    expect(within(rule).getByText('D:/fixture/a.txt')).toBeTruthy();
    expect(within(rule).queryByText('D:/fixture/c.txt')).toBeNull();
    current = [item('D:/fixture/d.txt')];
    fireEvent.click(within(rule).getByRole('button',{name:'用当前选区替换'}));
    expect(within(rule).queryByText('D:/fixture/a.txt')).toBeNull();
    expect(within(rule).getByText('D:/fixture/d.txt')).toBeTruthy();
    fireEvent.click(within(rule).getByRole('button',{name:'保存设置'}));
    await waitFor(() => expect(configure).toHaveBeenCalledTimes(1));
    expect(configure.mock.calls[0][0]).toMatchObject({id:'text.lens',paths:['D:/fixture/d.txt'],enabled:false,trigger:'manual'});
    await waitFor(() => expect(within(view.getByRole('region',{name:'文本统计规则'})).getByRole('button',{name:'执行一次'})).toHaveProperty('disabled',false));
    fireEvent.click(within(view.getByRole('region',{name:'文本统计规则'})).getByRole('button',{name:'执行一次'}));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(await within(view.getByRole('region',{name:'文本统计规则'})).findByText('已检查文件')).toBeTruthy();

    fireEvent.click(view.getByText('图片检查规则',{selector:'summary strong'}));
    current = [item('D:/fixture/b.png')];
    const image = view.getByRole('region',{name:'图片检查规则'});
    fireEvent.click(within(image).getByRole('button',{name:'追加当前选区'}));
    expect(within(image).getByText('D:/fixture/b.png')).toBeTruthy();
    fireEvent.click(within(image).getByRole('button',{name:'保存设置'}));
    await waitFor(() => expect(configure).toHaveBeenCalledTimes(2));
    expect(configure.mock.calls[1][0]).toMatchObject({id:'image.lens',paths:['D:/fixture/b.png'],enabled:false});
    expect(run).toHaveBeenCalledTimes(1);
  } finally {cleanup(); kernel.dispose();}
});

it('does not duplicate panels in project/library and does not poll inactive, embedded, or collapsed workspaces', async () => {
  const {kernel,list,run} = await boot();
  try {
    const intervalSpy = vi.spyOn(window,'setInterval');
    const clearSpy = vi.spyOn(window,'clearInterval');
    const scope = (workspace:'browse'|'archive'|'project'|'library',active=true, embedded=false) =>
      <WorkspaceScope kernel={kernel} workspace={workspace} active={active}>
        {embedded ? <EmbeddedWorkspace><WorkspaceFrame layout="browser" toolbar={<span/>} center={<span/>} status={<span/>}/></EmbeddedWorkspace> :
          <WorkspaceFrame layout={workspace === 'project' ? 'canvas' : workspace === 'library' ? 'catalog' : 'browser'} toolbar={<span/>} center={<span/>} status={<span/>}
            left={(workspace === 'project' || workspace === 'library') ? {label:'现有任务位置',content:<TaskPanel tasks={kernel.tasks} initiallyCollapsed/>} : false}/>}
      </WorkspaceScope>;
    const view = render(scope('browse'));
    expect(view.getAllByTestId('task-panel')).toHaveLength(1);
    openExtensionTasks(view);
    await waitFor(()=>expect(list).toHaveBeenCalledTimes(1));
    const pollIndex = intervalSpy.mock.calls.findIndex(([,ms])=>ms===1500);
    expect(pollIndex).toBeGreaterThanOrEqual(0);
    const token = intervalSpy.mock.results[pollIndex]!.value;
    view.rerender(scope('browse',false));
    expect(clearSpy).toHaveBeenCalledWith(token);
    expect(view.queryByTestId('task-panel')).toBeNull();
    view.rerender(scope('archive',true,true));
    expect(view.queryByTestId('task-panel')).toBeNull();
    view.rerender(scope('archive'));
    expect(view.getAllByTestId('task-panel')).toHaveLength(1);
    for(const workspace of ['project','library'] as const) {
      view.rerender(scope(workspace));
      expect(view.getAllByTestId('task-panel')).toHaveLength(1);
    }
    expect(run).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(1);
    await act(async()=>{ await kernel.disablePlugin('feature-extension-host'); });
    expect(view.queryByRole('button',{name:'扩展任务'})).toBeNull();
    expect(view.getAllByTestId('task-panel')).toHaveLength(1);
    // Core task tracking does not depend on the optional package host.
    view.rerender(scope('browse'));
    expect(view.getAllByTestId('task-panel')).toHaveLength(1);
    fireEvent.click(view.getByRole('button',{name:/^任务/}));
    expect(view.getByRole('group',{name:'任务筛选'})).toBeTruthy();
    expect(view.queryByRole('button',{name:'扩展任务'})).toBeNull();
    intervalSpy.mockRestore();clearSpy.mockRestore();
  } finally {cleanup(); kernel.dispose();}
});
